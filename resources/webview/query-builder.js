/* eslint-env browser */
(function () {
	'use strict';

	const MAX_SDBL_HIGHLIGHT_CHARS = 80000;
	const SDBL_DEBOUNCE_THRESHOLD_CHARS = 20000;

	const SDBL_KEYWORDS = new Set([
		'ВЫБРАТЬ', 'РАЗЛИЧНЫЕ', 'ПЕРВЫЕ', 'РАЗРЕШЕННЫЕ', 'ДЛЯ', 'ИЗМЕНЕНИЯ', 'КАК', 'ПОМЕСТИТЬ',
		'УНИЧТОЖИТЬ', 'ИЗ', 'ЛЕВОЕ', 'ПРАВОЕ', 'ПОЛНОЕ', 'ВНУТРЕННЕЕ', 'ВНЕШНЕЕ', 'СОЕДИНЕНИЕ',
		'ПО', 'ГДЕ', 'СГРУППИРОВАТЬ', 'ГРУППИРОВАТЬ', 'ИМЕЮЩИЕ', 'УПОРЯДОЧИТЬ', 'ВОЗР', 'УБЫВ',
		'АВТОУПОРЯДОЧИВАНИЕ', 'ОБЪЕДИНИТЬ', 'ВСЕ', 'ИТОГИ', 'ОБЩИЕ', 'ТОЛЬКО', 'ИЕРАРХИЯ',
		'ИЕРАРХИИ', 'ПЕРИОДАМИ', 'ИНДЕКСИРОВАТЬ', 'ССЫЛКА', 'МЕЖДУ', 'ПОДОБНО', 'СПЕЦСИМВОЛ',
		'ЕСТЬ', 'НЕ', 'И', 'ИЛИ', 'В', 'ВЫБОР', 'КОГДА', 'ТОГДА', 'ИНАЧЕ', 'КОНЕЦ',
		'SELECT', 'DISTINCT', 'TOP', 'ALLOWED', 'FOR', 'UPDATE', 'AS', 'INTO', 'DROP', 'FROM',
		'LEFT', 'RIGHT', 'FULL', 'INNER', 'OUTER', 'JOIN', 'ON', 'WHERE', 'GROUP', 'BY',
		'HAVING', 'ORDER', 'ASC', 'DESC', 'AUTOORDER', 'UNION', 'ALL', 'TOTALS', 'OVERALL',
		'ONLY', 'HIERARCHY', 'PERIODS', 'INDEX', 'REFS', 'BETWEEN', 'LIKE', 'ESCAPE', 'IS',
		'NOT', 'AND', 'OR', 'IN', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
	]);

	const SDBL_FUNCTIONS = new Set([
		'СУММА', 'КОЛИЧЕСТВО', 'МИНИМУМ', 'МАКСИМУМ', 'СРЕДНЕЕ', 'ПОДСТРОКА', 'ГОД', 'КВАРТАЛ',
		'МЕСЯЦ', 'ДЕНЬ', 'НЕДЕЛЯ', 'ДЕНЬГОДА', 'ДЕНЬНЕДЕЛИ', 'ЧАС', 'МИНУТА', 'СЕКУНДА',
		'НАЧАЛОПЕРИОДА', 'КОНЕЦПЕРИОДА', 'ДОБАВИТЬКДАТЕ', 'РАЗНОСТЬДАТ', 'ДАТАВРЕМЯ', 'ЕСТЬNULL',
		'ПРЕДСТАВЛЕНИЕ', 'ПРЕДСТАВЛЕНИЕСЫЛКИ', 'ТИПЗНАЧЕНИЯ', 'ТИП', 'ЗНАЧЕНИЕ', 'ВЫРАЗИТЬ',
		'АВТОНОМЕРЗАПИСИ', 'УРОВЕНЬ', 'УРОВЕНЬВГРУППИРОВКЕ', 'ДЛИНАСТРОКИ', 'СОКРЛП', 'ВРЕГ',
		'НРЕГ', 'ЗАПОЛНЕНО', 'СТРНАЙТИ', 'ЛЕВ', 'ПРАВ', 'СРЕД',
		'SUM', 'COUNT', 'MIN', 'MAX', 'AVG', 'SUBSTRING', 'YEAR', 'QUARTER', 'MONTH', 'DAY',
		'WEEK', 'DAYOFYEAR', 'WEEKDAY', 'HOUR', 'MINUTE', 'SECOND', 'BEGINOFPERIOD', 'ENDOFPERIOD',
		'DATEADD', 'DATEDIFF', 'DATETIME', 'ISNULL', 'PRESENTATION', 'REFPRESENTATION', 'VALUETYPE',
		'TYPE', 'VALUE', 'CAST', 'RECORDNUMBER', 'LEVEL', 'GROUPING', 'STRINGLENGTH', 'TRIMALL',
		'UPPER', 'LOWER', 'ISFILLED', 'STRFIND', 'LEFT', 'RIGHT', 'MID',
	]);

	const SDBL_CONSTANTS = new Set([
		'ИСТИНА', 'ЛОЖЬ', 'НЕОПРЕДЕЛЕНО', 'NULL', 'TRUE', 'FALSE', 'UNDEFINED', 'ПУСТАЯТАБЛИЦА', 'EMPTYTABLE',
	]);

	const SDBL_TOKEN_RE = /(\/\/[^\r\n]*)|("(?:""|[^"])*")|('[^'\r\n]*')|([{}])|(&[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)|([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)|(\d+(?:\.\d+)?)/g;

	function escapeSdblHtml(value) {
		return value
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;');
	}

	function isFollowedByParen(text, index) {
		for (let i = index; i < text.length; i += 1) {
			const ch = text[i];
			if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
				continue;
			}
			return ch === '(';
		}
		return false;
	}

	/**
	 * Однопроходный легкий лексер SDBL -> DocumentFragment для безопасной backdrop-подсветки через DOM.
	 */
	function highlightSdblToFragment(doc, text) {
		const frag = doc.createDocumentFragment();
		const src = typeof text === 'string' ? text : '';
		if (!src) {
			return frag;
		}
		const appendSpan = (cls, value) => {
			const span = doc.createElement('span');
			span.className = cls;
			span.textContent = value;
			frag.appendChild(span);
		};
		let lastIndex = 0;
		SDBL_TOKEN_RE.lastIndex = 0;
		let m;
		while ((m = SDBL_TOKEN_RE.exec(src)) !== null) {
			const idx = m.index;
			if (idx > lastIndex) {
				frag.appendChild(doc.createTextNode(src.slice(lastIndex, idx)));
			}
			const full = m[0];
			if (m[1]) {
				appendSpan('sdbl-comment', full);
			} else if (m[2] || m[3]) {
				appendSpan('sdbl-str', full);
			} else if (m[4]) {
				appendSpan('sdbl-dcs', full);
			} else if (m[5]) {
				appendSpan('sdbl-param', full);
			} else if (m[6]) {
				const prevIsDot = idx > 0 && src[idx - 1] === '.';
				if (prevIsDot) {
					frag.appendChild(doc.createTextNode(full));
				} else {
					const upper = full.toUpperCase();
					if (SDBL_FUNCTIONS.has(upper) && isFollowedByParen(src, idx + full.length)) {
						appendSpan('sdbl-fn', full);
					} else if (SDBL_CONSTANTS.has(upper)) {
						appendSpan('sdbl-const', full);
					} else if (SDBL_KEYWORDS.has(upper)) {
						appendSpan('sdbl-kw', full);
					} else {
						frag.appendChild(doc.createTextNode(full));
					}
				}
			} else if (m[7]) {
				appendSpan('sdbl-num', full);
			}
			lastIndex = idx + full.length;
		}
		if (lastIndex < src.length) {
			frag.appendChild(doc.createTextNode(src.slice(lastIndex)));
		}
		if (src.endsWith('\n')) {
			frag.appendChild(doc.createTextNode(' '));
		}
		return frag;
	}

	/**
	 * Однопроходный легкий лексер SDBL -> HTML для backdrop-подсветки `<textarea>`.
	 * Возвращает экранированный HTML со `<span class="sdbl-...">` без inline-стилей.
	 */
	function highlightSdblHtml(text) {
		const src = typeof text === 'string' ? text : '';
		if (!src) {
			return '';
		}
		let out = '';
		let lastIndex = 0;
		SDBL_TOKEN_RE.lastIndex = 0;
		let m;
		while ((m = SDBL_TOKEN_RE.exec(src)) !== null) {
			const idx = m.index;
			if (idx > lastIndex) {
				out += escapeSdblHtml(src.slice(lastIndex, idx));
			}
			const full = m[0];
			if (m[1]) {
				out += '<span class="sdbl-comment">' + escapeSdblHtml(full) + '</span>';
			} else if (m[2] || m[3]) {
				out += '<span class="sdbl-str">' + escapeSdblHtml(full) + '</span>';
			} else if (m[4]) {
				out += '<span class="sdbl-dcs">' + full + '</span>';
			} else if (m[5]) {
				out += '<span class="sdbl-param">' + escapeSdblHtml(full) + '</span>';
			} else if (m[6]) {
				const prevIsDot = idx > 0 && src[idx - 1] === '.';
				if (prevIsDot) {
					out += escapeSdblHtml(full);
				} else {
					const upper = full.toUpperCase();
					if (SDBL_FUNCTIONS.has(upper) && isFollowedByParen(src, idx + full.length)) {
						out += '<span class="sdbl-fn">' + escapeSdblHtml(full) + '</span>';
					} else if (SDBL_CONSTANTS.has(upper)) {
						out += '<span class="sdbl-const">' + escapeSdblHtml(full) + '</span>';
					} else if (SDBL_KEYWORDS.has(upper)) {
						out += '<span class="sdbl-kw">' + escapeSdblHtml(full) + '</span>';
					} else {
						out += escapeSdblHtml(full);
					}
				}
			} else if (m[7]) {
				out += '<span class="sdbl-num">' + full + '</span>';
			}
			lastIndex = idx + full.length;
		}
		if (lastIndex < src.length) {
			out += escapeSdblHtml(src.slice(lastIndex));
		}
		if (src.endsWith('\n')) {
			out += ' ';
		}
		return out;
	}

	/**
	 * Подключает легкую backdrop-подсветку SDBL к `<textarea>` с авто-отключением выше 80 КБ.
	 */
	function attachSdblHighlight(textarea, options) {
		if (!textarea || typeof document === 'undefined') {
			return null;
		}
		if (textarea.dataset && textarea.dataset.sdblAttached === '1') {
			return null;
		}
		const parent = textarea.parentNode;
		if (!parent) {
			return null;
		}
		if (textarea.dataset) {
			textarea.dataset.sdblAttached = '1';
		}

		const wrap = document.createElement('div');
		const extraClass = options && options.wrapClass ? ' ' + options.wrapClass : '';
		wrap.className = 'sdbl-editor-wrap' + extraClass;

		const backdrop = document.createElement('pre');
		backdrop.className = 'sdbl-editor-backdrop';
		backdrop.setAttribute('aria-hidden', 'true');

		const codeEl = document.createElement('code');
		codeEl.className = 'sdbl-editor-code';
		backdrop.appendChild(codeEl);

		parent.insertBefore(wrap, textarea);
		wrap.appendChild(backdrop);
		wrap.appendChild(textarea);
		textarea.classList.add('sdbl-editor-input');

		const protoDesc = typeof HTMLTextAreaElement !== 'undefined'
			? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
			: null;
		const readRawValue = () => (protoDesc && protoDesc.get ? protoDesc.get.call(textarea) : textarea.value);

		let lastRenderedText = null;
		let rafId = 0;

		const syncScroll = () => {
			backdrop.scrollTop = textarea.scrollTop;
			backdrop.scrollLeft = textarea.scrollLeft;
		};

		const applyHighlightNow = () => {
			rafId = 0;
			const text = readRawValue() || '';
			if (text === lastRenderedText) {
				syncScroll();
				return;
			}
			lastRenderedText = text;
			if (text.length > MAX_SDBL_HIGHLIGHT_CHARS) {
				wrap.classList.add('is-plain');
				codeEl.textContent = '';
			} else {
				wrap.classList.remove('is-plain');
				codeEl.replaceChildren(highlightSdblToFragment(document, text));
			}
			syncScroll();
		};

		const scheduleSync = () => {
			const text = readRawValue() || '';
			if (text.length <= SDBL_DEBOUNCE_THRESHOLD_CHARS || text.length > MAX_SDBL_HIGHLIGHT_CHARS) {
				if (rafId && typeof cancelAnimationFrame === 'function') {
					cancelAnimationFrame(rafId);
					rafId = 0;
				}
				applyHighlightNow();
				return;
			}
			if (!rafId && typeof requestAnimationFrame === 'function') {
				rafId = requestAnimationFrame(applyHighlightNow);
			} else if (!rafId) {
				applyHighlightNow();
			}
		};

		if (protoDesc && protoDesc.get && protoDesc.set) {
			Object.defineProperty(textarea, 'value', {
				configurable: true,
				get() {
					return protoDesc.get.call(this);
				},
				set(nextVal) {
					protoDesc.set.call(this, nextVal);
					applyHighlightNow();
				},
			});
		}

		textarea.addEventListener('input', scheduleSync);
		textarea.addEventListener('scroll', syncScroll, { passive: true });
		applyHighlightNow();
		return { sync: applyHighlightNow, syncScroll };
	}

	if (typeof window !== 'undefined') {
		window.highlightSdblHtml = highlightSdblHtml;
		window.highlightSdblToFragment = highlightSdblToFragment;
		window.attachSdblHighlight = attachSdblHighlight;
	}
	if (typeof module !== 'undefined' && module.exports) {
		module.exports = {
			MAX_SDBL_HIGHLIGHT_CHARS,
			highlightSdblHtml,
			highlightSdblToFragment,
			attachSdblHighlight,
		};
	}

	if (typeof window === 'undefined') {
		return;
	}

	/**
	 * Общий контроллер Конструктора запросов (6 вкладок + предпросмотр/правка текста + опции обработки результата).
	 * Используется как в модальном окне `form-viewer.html`, так и в standalone-панели `query-builder.html`.
	 */
	window.createQueryBuilderController = function createQueryBuilderController(deps) {
		const vscode = deps.vscode;
		const element = deps.element;
		const showModal = deps.showModal || function () {};
		const hideModal = deps.hideModal || function () {};
		const isStandalone = Boolean(deps.isStandalone);
		const isModalFrame = Boolean(deps.isModalFrame);

		const modal = document.getElementById('queryBuilderModal');
		const closeBtn = document.getElementById('qbCloseBtn');
		const openInTabBtn = document.getElementById('qbOpenInTabBtn');
		const cancelBtn = document.getElementById('qbCancelBtn');
		const okBtn = document.getElementById('qbOkBtn');
		const previewToggleBtn = document.getElementById('qbPreviewToggleBtn');
		const previewWrap = document.getElementById('qbPreviewWrap');
		const previewText = document.getElementById('qbPreviewText');
		const syncFromTextBtn = document.getElementById('qbSyncFromTextBtn');
		const resultOptionsBox = document.getElementById('qbResultOptionsBox');
		const resultKindSelect = document.getElementById('qbResultKind');
		const queryVarInput = document.getElementById('qbQueryVarName');
		const tabsWrap = document.getElementById('qbTabs');
		let qlFunctions = Array.isArray(deps.qlFunctions) ? deps.qlFunctions : [];
		let isDcsMode = Boolean(deps.isDcsMode);
		let showOpenInTab = deps.showOpenInTab !== undefined ? Boolean(deps.showOpenInTab) : (!isStandalone || isModalFrame);
		const tabPanels = {
			tables: document.getElementById('qbTabTables'),
			links: document.getElementById('qbTabLinks'),
			group: document.getElementById('qbTabGroup'),
			conditions: document.getElementById('qbTabConditions'),
			extra: document.getElementById('qbTabExtra'),
			order: document.getElementById('qbTabOrder'),
			unions: document.getElementById('qbTabUnions'),
			indexes: document.getElementById('qbTabIndexes'),
			totals: document.getElementById('qbTabTotals'),
			dcs: document.getElementById('qbTabDcs'),
			characteristics: document.getElementById('qbTabCharacteristics'),
			batch: document.getElementById('qbTabBatch'),
			query: document.getElementById('qbTabQuery'),
		};

		const dcsAdditiveUnion = document.getElementById('qbDcsAdditiveUnion');
		const dcsGroupingSetsInput = document.getElementById('qbDcsGroupingSetsInput');
		const dcsIndexSetsInput = document.getElementById('qbDcsIndexSetsInput');
		const dcsClauseAddBtn = document.getElementById('qbDcsClauseAddBtn');
		const dcsClausesBody = document.getElementById('qbDcsClausesBody');
		const charAddBtn = document.getElementById('qbCharAddBtn');
		const charsList = document.getElementById('qbCharsList');

		const activeBatchSelect = document.getElementById('qbActiveBatchSelect');
		const barAddBatchBtn = document.getElementById('qbBarAddBatchBtn');
		const barMoveUpBtn = document.getElementById('qbBarMoveUpBtn');
		const barMoveDownBtn = document.getElementById('qbBarMoveDownBtn');
		const barDelBatchBtn = document.getElementById('qbBarDelBatchBtn');
		const batchKindSelect = document.getElementById('qbBatchKindSelect');
		const batchTempTableInput = document.getElementById('qbBatchTempTableInput');

		const unionAddBtn = document.getElementById('qbUnionAddBtn');
		const unionsList = document.getElementById('qbUnionsList');
		const indexAddBtn = document.getElementById('qbIndexAddBtn');
		const indexAvailList = document.getElementById('qbIndexAvailList');
		const indexFieldsList = document.getElementById('qbIndexFieldsList');
		const totalsOverall = document.getElementById('qbTotalsOverall');
		const totalsAggAddBtn = document.getElementById('qbTotalsAggAddBtn');
		const totalsByAddBtn = document.getElementById('qbTotalsByAddBtn');
		const totalsAggBody = document.getElementById('qbTotalsAggBody');
		const totalsByList = document.getElementById('qbTotalsByList');

		const batchAddBtn = document.getElementById('qbBatchAddBtn');
		const batchAddDestroyBtn = document.getElementById('qbBatchAddDestroyBtn');
		const batchUpBtn = document.getElementById('qbBatchUpBtn');
		const batchDownBtn = document.getElementById('qbBatchDownBtn');
		const batchDelBtn = document.getElementById('qbBatchDelBtn');
		const batchListBody = document.getElementById('qbBatchListBody');

		const queryDbSearch = document.getElementById('qbQueryDbSearch');
		const queryDbTree = document.getElementById('qbQueryDbTree');
		const fullRefreshBtn = document.getElementById('qbFullRefreshBtn');
		const fullApplyBtn = document.getElementById('qbFullApplyBtn');
		const fullQueryText = document.getElementById('qbFullQueryText');
		const queryBatchesList = document.getElementById('qbQueryBatchesList');
		const queryParamsList = document.getElementById('qbQueryParamsList');
		const funcSearch = document.getElementById('qbFuncSearch');
		const queryFunctionsList = document.getElementById('qbQueryFunctionsList');
		const supportsBatches = deps.supportsBatches !== false && Boolean(activeBatchSelect || batchListBody);

		const dbSearch = document.getElementById('qbDbSearch');
		const dbTreeHost = document.getElementById('qbDbTree');
		const addTableBtn = document.getElementById('qbAddTableBtn');
		const removeTableBtn = document.getElementById('qbRemoveTableBtn');
		const clearTablesBtn = document.getElementById('qbClearTablesBtn');
		const editAliasBtn = document.getElementById('qbEditAliasBtn');
		const tableParamsBtn = document.getElementById('qbTableParamsBtn');
		const selectedTablesHost = document.getElementById('qbSelectedTables');
		const addFieldBtn = document.getElementById('qbAddFieldBtn');
		const addAllFieldsBtn = document.getElementById('qbAddAllFieldsBtn');
		const removeFieldBtn = document.getElementById('qbRemoveFieldBtn');
		const clearFieldsBtn = document.getElementById('qbClearFieldsBtn');
		const addCustomFieldBtn = document.getElementById('qbAddCustomFieldBtn');
		const editFieldBtn = document.getElementById('qbEditFieldBtn');
		const fieldUpBtn = document.getElementById('qbFieldUpBtn');
		const fieldDownBtn = document.getElementById('qbFieldDownBtn');
		const delFieldBtn = document.getElementById('qbDelFieldBtn');
		const selectedFieldsHost = document.getElementById('qbSelectedFields');
		const vparamsBox = document.getElementById('qbVirtualParamsBox');

		const linkAddBtn = document.getElementById('qbLinkAddBtn');
		const linksBody = document.getElementById('qbLinksBody');
		const groupFieldsList = document.getElementById('qbGroupFieldsList');
		const aggFieldsList = document.getElementById('qbAggFieldsList');
		const condAddBtn = document.getElementById('qbCondAddBtn');
		const condBody = document.getElementById('qbCondBody');
		const extraDistinct = document.getElementById('qbExtraDistinct');
		const extraAllowed = document.getElementById('qbExtraAllowed');
		const extraTopEnabled = document.getElementById('qbExtraTopEnabled');
		const extraTopN = document.getElementById('qbExtraTopN');
		const orderAddBtn = document.getElementById('qbOrderAddBtn');
		const orderBody = document.getElementById('qbOrderBody');

		let dbCatalog = [];
		const tableFieldsCache = new Map();
		const loadingTables = new Set();
		const expandedCats = new Set();
		const expandedDbTables = new Set();
		const expandedSelTables = new Set();

		let activeTab = 'tables';
		let currentMode = 'literal';
		let selectedDbItem = null; // { kind: 'table' | 'field', queryTable, fieldName, defaultAlias }
		let selectedSelTableIdx = -1;
		let selectedSelTableField = null; // { tableAlias, fieldName }
		let selectedOutFieldIdx = -1;
		let onApplyCallback = null;
		let onOpenInTabCallback = typeof deps.onOpenInTab === 'function' ? deps.onOpenInTab : null;
		let pendingApplyClose = false;
		let pendingTransferToTab = false;
		let textEditedManually = false;
		let manualTextSource = null; // 'full' | 'preview' | null
		let lastSyncedManualText = null;
		let lastActiveEditor = fullQueryText || previewText || null;

		const createEmptyModel = () => ({
			tables: [],
			joins: [],
			fields: [],
			groupByFields: [],
			conditions: [],
			orderBy: [],
			options: { distinct: false, allowed: false, autoOrder: false, topCount: undefined },
			tempTableName: '',
			destroyTempTableName: '',
			indexByFields: [],
			totals: { aggregates: [], byFields: [], overall: false },
			unions: [],
			isDcsMode: isDcsMode,
			dcsClauses: [],
			dcsCharacteristics: [],
			groupingSets: [],
			indexSets: [],
			isAdditiveUnion: false,
			tempTableMode: undefined,
		});

		const normalizeModel = (parsed) => {
			const parsedOpts = (parsed && parsed.options) || {};
			const rawTotals = (parsed && parsed.totals) || {};
			return {
				tables: Array.isArray(parsed && parsed.tables) ? parsed.tables.map((t) => Object.assign({}, t)) : [],
				joins: Array.isArray(parsed && parsed.joins) ? parsed.joins.map((j) => Object.assign({}, j)) : [],
				fields: Array.isArray(parsed && parsed.fields) ? parsed.fields.map((f) => Object.assign({}, f)) : [],
				groupByFields: Array.isArray(parsed && parsed.groupByFields) ? [...parsed.groupByFields] : [],
				conditions: Array.isArray(parsed && parsed.conditions) ? parsed.conditions.map((c) => Object.assign({}, c)) : [],
				orderBy: Array.isArray(parsed && parsed.orderBy) ? parsed.orderBy.map((o) => Object.assign({}, o)) : [],
				options: {
					distinct: Boolean(parsedOpts.distinct),
					allowed: Boolean(parsedOpts.allowed),
					autoOrder: Boolean(parsedOpts.autoOrder),
					topCount: parsedOpts.topCount,
				},
				tempTableName: (parsed && parsed.tempTableName) ? String(parsed.tempTableName) : '',
				destroyTempTableName: (parsed && parsed.destroyTempTableName) ? String(parsed.destroyTempTableName) : '',
				indexByFields: Array.isArray(parsed && parsed.indexByFields) ? [...parsed.indexByFields] : [],
				totals: {
					aggregates: Array.isArray(rawTotals.aggregates) ? rawTotals.aggregates.map((a) => Object.assign({}, a)) : [],
					byFields: Array.isArray(rawTotals.byFields) ? [...rawTotals.byFields] : [],
					overall: Boolean(rawTotals.overall),
				},
				unions: Array.isArray(parsed && parsed.unions)
					? parsed.unions.map((u) => {
							const copy = Object.assign({}, u);
							if (u && u.isAdditive !== undefined) {
								copy.isAdditive = Boolean(u.isAdditive);
							}
							return copy;
						})
					: [],
				isDcsMode: Boolean((parsed && parsed.isDcsMode) || isDcsMode),
				dcsClauses: Array.isArray(parsed && parsed.dcsClauses) ? parsed.dcsClauses.map((c) => Object.assign({}, c)) : [],
				dcsCharacteristics: Array.isArray(parsed && parsed.dcsCharacteristics)
					? parsed.dcsCharacteristics.map((ch) => Object.assign({}, ch))
					: [],
				groupingSets: Array.isArray(parsed && parsed.groupingSets)
					? parsed.groupingSets.map((g) => (Array.isArray(g) ? [...g] : []))
					: [],
				indexSets: Array.isArray(parsed && parsed.indexSets)
					? parsed.indexSets.map((s) => (Array.isArray(s) ? [...s] : []))
					: [],
				isAdditiveUnion: Boolean(parsed && parsed.isAdditiveUnion),
				tempTableMode: parsed && parsed.tempTableMode ? parsed.tempTableMode : undefined,
			};
		};

		let batches = [createEmptyModel()];
		let activeBatchIdx = 0;
		let model = batches[0];

		const getActiveTempTables = (beforeIndex) => {
			const limit = Math.max(0, Math.min(beforeIndex, batches.length));
			const active = new Map();
			for (let i = 0; i < limit; i += 1) {
				const b = batches[i];
				const destroyName = (b.destroyTempTableName || '').trim();
				if (destroyName) {
					active.delete(destroyName.toLowerCase());
					continue;
				}
				const tempName = (b.tempTableName || '').trim();
				if (!tempName) { continue; }
				const fieldNames = [];
				const seenFields = new Set();
				for (const f of b.fields || []) {
					const rawAlias = (f.alias || '').trim();
					let candidate = rawAlias;
					if (!candidate) {
						const expr = (f.expression || '').trim();
						if (expr === '*' || expr.endsWith('.*')) { continue; }
						const dotIdx = expr.lastIndexOf('.');
						candidate = dotIdx >= 0 ? expr.slice(dotIdx + 1).trim() : expr;
					}
					if (!candidate || seenFields.has(candidate.toLowerCase())) { continue; }
					seenFields.add(candidate.toLowerCase());
					fieldNames.push(candidate);
				}
				active.set(tempName.toLowerCase(), { name: tempName, fields: fieldNames });
			}
			return Array.from(active.values());
		};

		const findTempTableDef = (tableName) => {
			if (!tableName) { return null; }
			const low = tableName.toLowerCase();
			return getActiveTempTables(activeBatchIdx).find((t) => t.name.toLowerCase() === low) || null;
		};

		const collectCandidateFieldNames = () => {
			const seen = new Set();
			const out = [];
			const push = (v) => {
				const s = String(v || '').trim();
				if (!s || s === '*' || s.endsWith('.*') || seen.has(s.toLowerCase())) { return; }
				seen.add(s.toLowerCase());
				out.push(s);
			};
			for (const f of model.fields || []) {
				push(f.alias || f.expression);
			}
			for (const t of model.tables || []) {
				const vt = findTempTableDef(t.table);
				const fields = vt ? vt.fields.map((name) => ({ name })) : (tableFieldsCache.get(t.table) || []);
				for (const fld of fields) {
					push(t.alias + '.' + fld.name);
				}
			}
			return out;
		};

		const extractParamsFromTextLocal = (text) => {
			const masked = String(text || '').replace(/\/\/[^\n]*/g, ' ').replace(/"(?:""|[^"])*"/g, ' ');
			const seen = new Set();
			const params = [];
			for (const m of masked.matchAll(/&([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)/g)) {
				const name = m[1];
				if (!seen.has(name.toLowerCase())) {
					seen.add(name.toLowerCase());
					params.push(name);
				}
			}
			return params;
		};

		const insertTextAtCursor = (targetEl, snippet) => {
			const editor = targetEl || lastActiveEditor || fullQueryText || previewText;
			if (!editor || !snippet) { return; }
			const start = typeof editor.selectionStart === 'number' ? editor.selectionStart : editor.value.length;
			const end = typeof editor.selectionEnd === 'number' ? editor.selectionEnd : start;
			const before = editor.value.slice(0, start);
			const after = editor.value.slice(end);
			editor.value = before + snippet + after;
			const nextPos = start + snippet.length;
			editor.focus();
			if (typeof editor.setSelectionRange === 'function') {
				editor.setSelectionRange(nextPos, nextPos);
			}
			textEditedManually = true;
			if (editor === fullQueryText) {
				manualTextSource = 'full';
				if (previewText) { previewText.value = editor.value; }
			} else if (editor === previewText) {
				manualTextSource = 'preview';
				if (fullQueryText) { fullQueryText.value = editor.value; }
			}
			lastSyncedManualText = null;
			renderQueryParams(extractParamsFromTextLocal(editor.value));
		};

		const hideModalSilently = () => {
			if (!isStandalone && modal) {
				hideModal(modal);
			}
			onApplyCallback = null;
			onOpenInTabCallback = typeof deps.onOpenInTab === 'function' ? deps.onOpenInTab : null;
			pendingApplyClose = false;
			pendingTransferToTab = false;
		};

		const close = () => {
			hideModalSilently();
			if (isStandalone) {
				vscode.postMessage({ type: 'cancelQueryBuilder' });
			}
		};

		const ensureFieldsLoaded = (queryTable) => {
			if (!queryTable || findTempTableDef(queryTable) || tableFieldsCache.has(queryTable) || loadingTables.has(queryTable)) { return; }
			loadingTables.add(queryTable);
			vscode.postMessage({ type: 'queryDbExpandTable', queryTable });
		};

		const uniqueAlias = (base) => {
			const clean = String(base || 'Таблица').replace(/[^А-Яа-яЁёA-Za-z0-9_]/g, '') || 'Таблица';
			const used = new Set(model.tables.map((t) => t.alias.toLowerCase()));
			if (!used.has(clean.toLowerCase())) { return clean; }
			let i = 1;
			while (used.has((clean + i).toLowerCase())) { i += 1; }
			return clean + i;
		};

		const addQueryTable = (queryTable, defaultAlias) => {
			if (!queryTable) { return; }
			const alias = uniqueAlias(defaultAlias || queryTable.split('.').pop());
			const entry = { table: queryTable, alias };
			model.tables.push(entry);
			selectedSelTableIdx = model.tables.length - 1;
			expandedSelTables.add(alias);
			textEditedManually = false;
			ensureFieldsLoaded(queryTable);
			renderAll();
		};

		const addOutField = (expression, alias) => {
			if (!expression) { return; }
			const cleanAlias = alias || (expression.includes('.') ? expression.split('.').pop() : expression);
			if (model.fields.some((f) => f.expression === expression)) { return; }
			model.fields.push({ expression, alias: cleanAlias, aggregate: '' });
			selectedOutFieldIdx = model.fields.length - 1;
			textEditedManually = false;
			renderAll();
		};

		const renderDbTree = () => {
			if (!dbTreeHost) { return; }
			dbTreeHost.textContent = '';
			const q = (dbSearch ? dbSearch.value : '').trim().toLowerCase();
			const tempTables = getActiveTempTables(activeBatchIdx).filter((t) =>
				!q || t.name.toLowerCase().includes(q)
			);
			if (tempTables.length > 0) {
				const vtCatKey = '__temp_tables__';
				const isVtCatExp = Boolean(q) || expandedCats.has(vtCatKey) || tempTables.length > 0;
				const vtCatRow = element('div', 'qb-node-row');
				vtCatRow.append(element('span', 'qb-node-toggle', isVtCatExp ? '▾' : '▸'));
				vtCatRow.append(element('span', null, 'Временные таблицы'));
				vtCatRow.append(element('span', 'qb-node-sub', String(tempTables.length)));
				vtCatRow.addEventListener('click', () => {
					if (expandedCats.has(vtCatKey)) { expandedCats.delete(vtCatKey); }
					else { expandedCats.add(vtCatKey); }
					renderDbTree();
				});
				dbTreeHost.append(vtCatRow);
				if (isVtCatExp) {
					for (const vt of tempTables) {
						const isSelected = selectedDbItem && selectedDbItem.kind === 'table' && selectedDbItem.queryTable === vt.name;
						const isTblExp = expandedDbTables.has('vt:' + vt.name);
						const tRow = element('div', 'qb-node-row' + (isSelected ? ' is-selected' : ''));
						tRow.style.paddingLeft = '18px';
						const tw = element('span', 'qb-node-toggle', isTblExp ? '▾' : '▸');
						tw.addEventListener('click', (ev) => {
							ev.stopPropagation();
							if (expandedDbTables.has('vt:' + vt.name)) { expandedDbTables.delete('vt:' + vt.name); }
							else { expandedDbTables.add('vt:' + vt.name); }
							renderDbTree();
						});
						tRow.append(tw);
						tRow.append(element('span', null, vt.name));
						tRow.append(element('span', 'qb-node-sub', 'ВТ'));
						tRow.addEventListener('click', () => {
							selectedDbItem = { kind: 'table', queryTable: vt.name, defaultAlias: vt.name };
							renderDbTree();
						});
						tRow.addEventListener('dblclick', () => {
							addQueryTable(vt.name, vt.name);
						});
						dbTreeHost.append(tRow);
						if (isTblExp) {
							for (const fName of vt.fields) {
								const isFSel = selectedDbItem && selectedDbItem.kind === 'field' && selectedDbItem.queryTable === vt.name && selectedDbItem.fieldName === fName;
								const fRow = element('div', 'qb-node-row' + (isFSel ? ' is-selected' : ''));
								fRow.style.paddingLeft = '34px';
								fRow.append(element('span', 'qb-node-toggle', '·'));
								fRow.append(element('span', null, fName));
								fRow.addEventListener('click', () => {
									selectedDbItem = { kind: 'field', queryTable: vt.name, defaultAlias: vt.name, fieldName: fName };
									renderDbTree();
								});
								fRow.addEventListener('dblclick', () => {
									let existing = model.tables.find((t) => t.table === vt.name);
									if (!existing) {
										addQueryTable(vt.name, vt.name);
										existing = model.tables[model.tables.length - 1];
									}
									addOutField(existing.alias + '.' + fName, fName);
								});
								dbTreeHost.append(fRow);
							}
						}
					}
				}
			}
			if (dbCatalog.length === 0 && tempTables.length === 0) {
				dbTreeHost.append(element('div', 'empty-note', 'Загрузка базы данных...'));
				return;
			}
			for (const cat of dbCatalog) {
				const tables = (cat.tables || []).filter((t) =>
					!q ||
					(t.name || '').toLowerCase().includes(q) ||
					(t.synonym || '').toLowerCase().includes(q) ||
					(t.queryTable || '').toLowerCase().includes(q)
				);
				if (tables.length === 0 && q) { continue; }
				const catKey = cat.id || cat.label;
				const isCatExp = Boolean(q) || expandedCats.has(catKey);
				const catRow = element('div', 'qb-node-row');
				catRow.append(element('span', 'qb-node-toggle', isCatExp ? '▾' : '▸'));
				catRow.append(element('span', null, cat.label || cat.id));
				catRow.addEventListener('click', () => {
					if (expandedCats.has(catKey)) { expandedCats.delete(catKey); }
					else { expandedCats.add(catKey); }
					renderDbTree();
				});
				dbTreeHost.append(catRow);
				if (!isCatExp) { continue; }

				for (const tbl of tables) {
					const tblLabel = tbl.synonym && tbl.synonym !== tbl.name ? `${tbl.name} (${tbl.synonym})` : tbl.name;
					const isSelected = selectedDbItem && selectedDbItem.kind === 'table' && selectedDbItem.queryTable === tbl.queryTable;
					const isTblExp = expandedDbTables.has(tbl.queryTable);
					const tRow = element('div', 'qb-node-row' + (isSelected ? ' is-selected' : ''));
					tRow.style.paddingLeft = '18px';
					const tw = element('span', 'qb-node-toggle', isTblExp ? '▾' : '▸');
					tw.addEventListener('click', (ev) => {
						ev.stopPropagation();
						if (expandedDbTables.has(tbl.queryTable)) { expandedDbTables.delete(tbl.queryTable); }
						else {
							expandedDbTables.add(tbl.queryTable);
							ensureFieldsLoaded(tbl.queryTable);
						}
						renderDbTree();
					});
					tRow.append(tw);
					tRow.append(element('span', null, tblLabel));
					tRow.addEventListener('click', () => {
						selectedDbItem = { kind: 'table', queryTable: tbl.queryTable, defaultAlias: tbl.name };
						ensureFieldsLoaded(tbl.queryTable);
						renderDbTree();
					});
					tRow.addEventListener('dblclick', () => {
						addQueryTable(tbl.queryTable, tbl.name);
					});
					dbTreeHost.append(tRow);

					if (isTblExp) {
						for (const vt of tbl.virtualTables || []) {
							const isVtSel = selectedDbItem && selectedDbItem.kind === 'table' && selectedDbItem.queryTable === vt.queryTable;
							const vtRow = element('div', 'qb-node-row' + (isVtSel ? ' is-selected' : ''));
							vtRow.style.paddingLeft = '34px';
							vtRow.append(element('span', 'qb-node-toggle', '◆'));
							vtRow.append(element('span', null, vt.name));
							vtRow.append(element('span', 'qb-node-sub', 'вирт.'));
							vtRow.addEventListener('click', () => {
								selectedDbItem = { kind: 'table', queryTable: vt.queryTable, defaultAlias: tbl.name + vt.name };
								ensureFieldsLoaded(vt.queryTable);
								renderDbTree();
							});
							vtRow.addEventListener('dblclick', () => {
								addQueryTable(vt.queryTable, tbl.name + vt.name);
							});
							dbTreeHost.append(vtRow);
						}
						for (const ts of tbl.tabularSections || []) {
							const isTsSel = selectedDbItem && selectedDbItem.kind === 'table' && selectedDbItem.queryTable === ts.queryTable;
							const tsRow = element('div', 'qb-node-row' + (isTsSel ? ' is-selected' : ''));
							tsRow.style.paddingLeft = '34px';
							tsRow.append(element('span', 'qb-node-toggle', '▤'));
							tsRow.append(element('span', null, ts.name));
							tsRow.append(element('span', 'qb-node-sub', 'ТЧ'));
							tsRow.addEventListener('click', () => {
								selectedDbItem = { kind: 'table', queryTable: ts.queryTable, defaultAlias: ts.name };
								ensureFieldsLoaded(ts.queryTable);
								renderDbTree();
							});
							tsRow.addEventListener('dblclick', () => {
								addQueryTable(ts.queryTable, ts.name);
							});
							dbTreeHost.append(tsRow);
						}
						const fields = tableFieldsCache.get(tbl.queryTable) || [];
						if (fields.length === 0 && loadingTables.has(tbl.queryTable)) {
							const loadingRow = element('div', 'empty-note', 'Загрузка полей...');
							loadingRow.style.paddingLeft = '36px';
							dbTreeHost.append(loadingRow);
						} else {
							for (const f of fields) {
								if (f.isTabularSection) { continue; }
								const isFSel = selectedDbItem && selectedDbItem.kind === 'field' && selectedDbItem.queryTable === tbl.queryTable && selectedDbItem.fieldName === f.name;
								const fRow = element('div', 'qb-node-row' + (isFSel ? ' is-selected' : ''));
								fRow.style.paddingLeft = '34px';
								fRow.append(element('span', 'qb-node-toggle', '·'));
								fRow.append(element('span', null, f.name));
								if (f.type) {
									fRow.append(element('span', 'qb-node-sub', f.type));
								}
								fRow.addEventListener('click', () => {
									selectedDbItem = { kind: 'field', queryTable: tbl.queryTable, defaultAlias: tbl.name, fieldName: f.name };
									renderDbTree();
								});
								fRow.addEventListener('dblclick', () => {
									let existing = model.tables.find((t) => t.table === tbl.queryTable);
									if (!existing) {
										addQueryTable(tbl.queryTable, tbl.name);
										existing = model.tables[model.tables.length - 1];
									}
									addOutField(existing.alias + '.' + f.name, f.name);
								});
								dbTreeHost.append(fRow);
							}
						}
					}
				}
			}
		};

		const renderSelectedTables = () => {
			if (!selectedTablesHost) { return; }
			selectedTablesHost.textContent = '';
			if (model.tables.length === 0) {
				selectedTablesHost.append(element('div', 'empty-note', 'Перенесите таблицы из «Базы данных» →'));
			}
			model.tables.forEach((tbl, idx) => {
				const isExp = expandedSelTables.has(tbl.alias);
				const isSel = selectedSelTableIdx === idx && !selectedSelTableField;
				const tRow = element('div', 'qb-node-row' + (isSel ? ' is-selected' : ''));
				const tw = element('span', 'qb-node-toggle', isExp ? '▾' : '▸');
				tw.addEventListener('click', (ev) => {
					ev.stopPropagation();
					if (expandedSelTables.has(tbl.alias)) { expandedSelTables.delete(tbl.alias); }
					else {
						expandedSelTables.add(tbl.alias);
						ensureFieldsLoaded(tbl.table);
					}
					renderSelectedTables();
				});
				tRow.append(tw);
				const displayTitle = tbl.alias === tbl.table.split('.').pop() ? tbl.table : `${tbl.table} (${tbl.alias})`;
				tRow.append(element('span', null, displayTitle));
				tRow.addEventListener('click', () => {
					selectedSelTableIdx = idx;
					selectedSelTableField = null;
					ensureFieldsLoaded(tbl.table);
					renderSelectedTables();
					renderVirtualParams();
				});
				tRow.addEventListener('dblclick', () => {
					const vtDef = findTempTableDef(tbl.table);
					const fields = vtDef ? vtDef.fields.map((name) => ({ name })) : (tableFieldsCache.get(tbl.table) || []);
					for (const f of fields) {
						addOutField(tbl.alias + '.' + f.name, f.name);
					}
				});
				selectedTablesHost.append(tRow);

				if (isExp) {
					const vtDef = findTempTableDef(tbl.table);
					const fields = vtDef ? vtDef.fields.map((name) => ({ name })) : (tableFieldsCache.get(tbl.table) || []);
					if (fields.length === 0) {
						const note = element('div', 'empty-note', loadingTables.has(tbl.table) ? 'Загрузка...' : 'Нет полей');
						note.style.paddingLeft = '22px';
						selectedTablesHost.append(note);
					} else {
						for (const f of fields) {
							const isFSel = selectedSelTableField && selectedSelTableField.tableAlias === tbl.alias && selectedSelTableField.fieldName === f.name;
							const fRow = element('div', 'qb-node-row' + (isFSel ? ' is-selected' : ''));
							fRow.style.paddingLeft = '20px';
							fRow.append(element('span', 'qb-node-toggle', '·'));
							fRow.append(element('span', null, f.name));
							fRow.addEventListener('click', () => {
								selectedSelTableIdx = idx;
								selectedSelTableField = { tableAlias: tbl.alias, fieldName: f.name };
								renderSelectedTables();
								renderVirtualParams();
							});
							fRow.addEventListener('dblclick', () => {
								addOutField(tbl.alias + '.' + f.name, f.name);
							});
							selectedTablesHost.append(fRow);
						}
					}
				}
			});
			renderVirtualParams();
		};

		const renderVirtualParams = () => {
			if (!vparamsBox) { return; }
			const tbl = model.tables[selectedSelTableIdx];
			const isVirtual = tbl && /\.(?:СрезПоследних|СрезПервых|Остатки|Обороты|ОстаткиИОбороты|ДвиженияССубконто|Субконто)$/i.test(tbl.table);
			if (tableParamsBtn) { tableParamsBtn.classList.toggle('hidden', !isVirtual); }
			if (!isVirtual) {
				vparamsBox.classList.add('hidden');
				vparamsBox.textContent = '';
				return;
			}
			vparamsBox.classList.remove('hidden');
			vparamsBox.textContent = '';
			vparamsBox.append(element('div', 'dl-section-title', `Параметры виртуальной таблицы «${tbl.alias}»:`));
			const row = element('div', 'qb-vparams-grid');
			const lbl = element('label');
			lbl.append(element('span', null, 'Список параметров (через запятую):'));
			const inp = document.createElement('input');
			inp.type = 'text';
			inp.style.width = '340px';
			inp.value = tbl.virtualParams || '';
			inp.placeholder = '&Период, Товар = &Товар';
			inp.addEventListener('input', () => {
				tbl.virtualParams = inp.value;
				textEditedManually = false;
			});
			lbl.append(inp);
			row.append(lbl);
			vparamsBox.append(row);
		};

		const renderSelectedFields = () => {
			if (!selectedFieldsHost) { return; }
			selectedFieldsHost.textContent = '';
			if (model.fields.length === 0) {
				selectedFieldsHost.append(element('div', 'empty-note', 'Поля не выбраны (будет добавлено * при генерации)'));
				return;
			}
			model.fields.forEach((f, idx) => {
				const row = element('div', 'qb-node-row' + (selectedOutFieldIdx === idx ? ' is-selected' : ''));
				const label = f.aggregate ? `${f.aggregate}(${f.expression})` : f.expression;
				row.append(element('span', null, label));
				if (f.alias && f.alias !== f.expression.split('.').pop()) {
					row.append(element('span', 'qb-node-sub', 'КАК ' + f.alias));
				}
				row.addEventListener('click', () => {
					selectedOutFieldIdx = idx;
					renderSelectedFields();
				});
				selectedFieldsHost.append(row);
			});
		};

		const renderLinks = () => {
			if (!linksBody) { return; }
			linksBody.textContent = '';
			model.joins.forEach((j, idx) => {
				const tr = document.createElement('tr');
				const mkSelect = (val, onChange) => {
					const s = document.createElement('select');
					for (const tbl of model.tables) {
						const o = document.createElement('option');
						o.value = tbl.alias;
						o.textContent = tbl.alias;
						if (tbl.alias === val) { o.selected = true; }
						s.append(o);
					}
					s.addEventListener('change', () => {
						textEditedManually = false;
						onChange(s.value);
					});
					return s;
				};
				const tdL = document.createElement('td');
				tdL.append(mkSelect(j.leftTable, (v) => { j.leftTable = v; }));
				const tdT = document.createElement('td');
				const sType = document.createElement('select');
				for (const jt of [['LEFT', 'ЛЕВОЕ СОЕДИНЕНИЕ'], ['INNER', 'ВНУТРЕННЕЕ СОЕДИНЕНИЕ'], ['RIGHT', 'ПРАВОЕ СОЕДИНЕНИЕ'], ['FULL', 'ПОЛНОЕ СОЕДИНЕНИЕ']]) {
					const o = document.createElement('option');
					o.value = jt[0];
					o.textContent = jt[1];
					if (j.joinType === jt[0]) { o.selected = true; }
					sType.append(o);
				}
				sType.addEventListener('change', () => {
					textEditedManually = false;
					j.joinType = sType.value;
				});
				tdT.append(sType);
				const tdR = document.createElement('td');
				tdR.append(mkSelect(j.rightTable, (v) => { j.rightTable = v; }));
				const tdC = document.createElement('td');
				const cInp = document.createElement('input');
				cInp.type = 'text';
				cInp.value = j.condition || '';
				cInp.placeholder = 'Т1.Ссылка = Т2.Ссылка';
				cInp.addEventListener('input', () => {
					textEditedManually = false;
					j.condition = cInp.value;
				});
				tdC.append(cInp);
				const tdDel = document.createElement('td');
				const dBtn = element('button', 'data-tool-btn', '×');
				dBtn.type = 'button';
				dBtn.addEventListener('click', () => {
					textEditedManually = false;
					model.joins.splice(idx, 1);
					renderLinks();
				});
				tdDel.append(dBtn);
				tr.append(tdL, tdT, tdR, tdC, tdDel);
				linksBody.append(tr);
			});
		};

		const renderGrouping = () => {
			if (!groupFieldsList || !aggFieldsList) { return; }
			groupFieldsList.textContent = '';
			aggFieldsList.textContent = '';
			if (model.fields.length === 0) {
				groupFieldsList.append(element('div', 'empty-note', 'Сначала выберите поля'));
				return;
			}
			for (const f of model.fields) {
				const gRow = element('div', 'qb-node-row');
				const chk = document.createElement('input');
				chk.type = 'checkbox';
				chk.checked = model.groupByFields.includes(f.expression);
				chk.addEventListener('change', () => {
					textEditedManually = false;
					if (chk.checked) {
						if (!model.groupByFields.includes(f.expression)) { model.groupByFields.push(f.expression); }
						f.aggregate = '';
					} else {
						model.groupByFields = model.groupByFields.filter((g) => g !== f.expression);
					}
					renderGrouping();
					renderSelectedFields();
				});
				gRow.append(chk, element('span', null, f.alias || f.expression));
				groupFieldsList.append(gRow);

				const aRow = element('div', 'qb-node-row');
				aRow.append(element('span', null, f.alias || f.expression));
				const sel = document.createElement('select');
				sel.style.marginLeft = 'auto';
				for (const ag of [['', '(нет)'], ['SUM', 'СУММА'], ['COUNT', 'КОЛИЧЕСТВО'], ['MAX', 'МАКСИМУМ'], ['MIN', 'МИНИМУМ'], ['AVG', 'СРЕДНЕЕ']]) {
					const o = document.createElement('option');
					o.value = ag[0];
					o.textContent = ag[1];
					if ((f.aggregate || '') === ag[0]) { o.selected = true; }
					sel.append(o);
				}
				sel.addEventListener('change', () => {
					textEditedManually = false;
					f.aggregate = sel.value;
					if (f.aggregate) {
						model.groupByFields = model.groupByFields.filter((g) => g !== f.expression);
					}
					renderGrouping();
					renderSelectedFields();
				});
				aRow.append(sel);
				aggFieldsList.append(aRow);
			}
		};

		const renderConditions = () => {
			if (!condBody) { return; }
			condBody.textContent = '';
			model.conditions.forEach((c, idx) => {
				const tr = document.createElement('tr');
				const tdE = document.createElement('td');
				const inp = document.createElement('input');
				inp.type = 'text';
				const displayExpr = c.raw !== undefined && c.raw !== ''
					? c.raw
					: [c.field, c.operator, c.value].filter(Boolean).join(' ');
				inp.value = displayExpr;
				inp.placeholder = 'Таблица.Поле = &Параметр';
				inp.addEventListener('input', () => {
					textEditedManually = false;
					c.raw = inp.value;
					c.field = inp.value;
					c.operator = '=';
					c.value = '';
				});
				tdE.append(inp);
				const tdC = document.createElement('td');
				tdC.className = 'dl-cell-center';
				const chk = document.createElement('input');
				chk.type = 'checkbox';
				chk.checked = c.active !== false;
				chk.addEventListener('change', () => {
					textEditedManually = false;
					c.active = chk.checked;
				});
				tdC.append(chk);
				const tdD = document.createElement('td');
				const b = element('button', 'data-tool-btn', '×');
				b.type = 'button';
				b.addEventListener('click', () => {
					textEditedManually = false;
					model.conditions.splice(idx, 1);
					renderConditions();
				});
				tdD.append(b);
				tr.append(tdE, tdC, tdD);
				condBody.append(tr);
			});
		};

		const renderExtra = () => {
			const opts = model.options || { distinct: false, allowed: false, autoOrder: false, topCount: undefined };
			if (extraDistinct) { extraDistinct.checked = Boolean(opts.distinct); }
			if (extraAllowed) { extraAllowed.checked = Boolean(opts.allowed); }
			const hasTop = typeof opts.topCount === 'number' && opts.topCount > 0;
			if (extraTopEnabled) { extraTopEnabled.checked = hasTop; }
			if (extraTopN) {
				extraTopN.disabled = !hasTop;
				extraTopN.value = hasTop ? String(opts.topCount) : '';
			}
		};

		const renderOrder = () => {
			if (!orderBody) { return; }
			orderBody.textContent = '';
			model.orderBy.forEach((oItem, idx) => {
				const tr = document.createElement('tr');
				const tdF = document.createElement('td');
				const inp = document.createElement('input');
				inp.type = 'text';
				inp.value = oItem.field || '';
				inp.placeholder = 'Поле сортировки';
				inp.addEventListener('input', () => {
					textEditedManually = false;
					oItem.field = inp.value;
				});
				tdF.append(inp);
				const tdDir = document.createElement('td');
				const sel = document.createElement('select');
				for (const d of [['ASC', 'ВОЗР'], ['DESC', 'УБЫВ']]) {
					const opt = document.createElement('option');
					opt.value = d[0];
					opt.textContent = d[1];
					if ((oItem.direction || 'ASC') === d[0]) { opt.selected = true; }
					sel.append(opt);
				}
				sel.addEventListener('change', () => {
					textEditedManually = false;
					oItem.direction = sel.value;
				});
				tdDir.append(sel);
				const tdD = document.createElement('td');
				const b = element('button', 'data-tool-btn', '×');
				b.type = 'button';
				b.addEventListener('click', () => {
					textEditedManually = false;
					model.orderBy.splice(idx, 1);
					renderOrder();
				});
				tdD.append(b);
				tr.append(tdF, tdDir, tdD);
				orderBody.append(tr);
			});
		};

		const batchTitleLabel = (b, idx) => {
			if (b.destroyTempTableName && b.destroyTempTableName.trim()) {
				return `Пакет ${idx + 1}: УНИЧТОЖИТЬ ${b.destroyTempTableName.trim()}`;
			}
			if (b.tempTableName && b.tempTableName.trim()) {
				return `Пакет ${idx + 1}: ПОМЕСТИТЬ ${b.tempTableName.trim()}`;
			}
			return `Пакет ${idx + 1}: Обычный`;
		};

		const selectBatch = (idx) => {
			if (idx < 0 || idx >= batches.length) { return; }
			activeBatchIdx = idx;
			model = batches[activeBatchIdx];
			selectedSelTableIdx = model.tables.length > 0 ? 0 : -1;
			selectedSelTableField = null;
			selectedOutFieldIdx = model.fields.length > 0 ? 0 : -1;
			for (const tbl of model.tables) {
				expandedSelTables.add(tbl.alias);
				ensureFieldsLoaded(tbl.table);
			}
			renderAll();
		};

		const renderBatchControls = () => {
			if (activeBatchSelect) {
				activeBatchSelect.textContent = '';
				batches.forEach((b, idx) => {
					const opt = document.createElement('option');
					opt.value = String(idx);
					opt.textContent = batchTitleLabel(b, idx);
					if (idx === activeBatchIdx) { opt.selected = true; }
					activeBatchSelect.append(opt);
				});
			}
			if (batchKindSelect && batchTempTableInput) {
				if (model.destroyTempTableName && model.destroyTempTableName.trim()) {
					batchKindSelect.value = 'destroy';
					batchTempTableInput.classList.remove('hidden');
					batchTempTableInput.value = model.destroyTempTableName;
				} else if (model.tempTableName && model.tempTableName.trim()) {
					batchKindSelect.value = 'into';
					batchTempTableInput.classList.remove('hidden');
					batchTempTableInput.value = model.tempTableName;
				} else {
					batchKindSelect.value = 'select';
					batchTempTableInput.classList.add('hidden');
					batchTempTableInput.value = '';
				}
			}
			if (barDelBatchBtn) { barDelBatchBtn.disabled = batches.length <= 1; }
			if (barMoveUpBtn) { barMoveUpBtn.disabled = activeBatchIdx <= 0; }
			if (barMoveDownBtn) { barMoveDownBtn.disabled = activeBatchIdx >= batches.length - 1; }
		};

		const renderUnions = () => {
			if (!unionsList) { return; }
			unionsList.textContent = '';
			if (!Array.isArray(model.unions)) { model.unions = []; }
			if (model.unions.length === 0) {
				unionsList.append(element('div', 'empty-note', 'Нет объединённых запросов. Нажмите «+ Добавить объединение», чтобы добавить ветку ОБЪЕДИНИТЬ [ВСЕ].'));
				return;
			}
			model.unions.forEach((u, idx) => {
				const card = element('div', 'qb-union-card');
				const head = element('div', 'qb-union-head');
				const left = element('div', 'dl-mini-actions');
				left.append(element('span', 'dl-section-title', `Объединение #${idx + 1}`));
				const chkLbl = element('label', 'te-check-label');
				const chk = document.createElement('input');
				chk.type = 'checkbox';
				chk.checked = Boolean(u.all);
				chk.addEventListener('change', () => {
					textEditedManually = false;
					u.all = chk.checked;
				});
				chkLbl.append(chk, element('span', null, 'ОБЪЕДИНИТЬ ВСЕ'));
				left.append(chkLbl);
				if (isDcsMode || u.isAdditive !== undefined) {
					const addLbl = element('label', 'te-check-label');
					const addChk = document.createElement('input');
					addChk.type = 'checkbox';
					addChk.checked = u.isAdditive !== undefined ? Boolean(u.isAdditive) : Boolean(model.isAdditiveUnion);
					addChk.addEventListener('change', () => {
						textEditedManually = false;
						manualTextSource = null;
						u.isAdditive = addChk.checked;
					});
					addLbl.append(addChk, element('span', null, 'ДОБАВИТЬ'));
					left.append(addLbl);
				}

				const actions = element('div', 'dl-mini-actions');
				const tplBtn = element('button', 'data-tool-btn', 'Шаблон ВЫБРАТЬ');
				tplBtn.type = 'button';
				tplBtn.addEventListener('click', () => {
					textEditedManually = false;
					u.rawQuery = 'ВЫБРАТЬ\n\t*\nИЗ\n\tСправочник.Имя КАК Таблица';
					renderUnions();
				});
				const upBtn = element('button', 'data-tool-btn', '↑');
				upBtn.type = 'button';
				upBtn.disabled = idx === 0;
				upBtn.addEventListener('click', () => {
					const tmp = model.unions[idx - 1];
					model.unions[idx - 1] = model.unions[idx];
					model.unions[idx] = tmp;
					textEditedManually = false;
					renderUnions();
				});
				const dnBtn = element('button', 'data-tool-btn', '↓');
				dnBtn.type = 'button';
				dnBtn.disabled = idx === model.unions.length - 1;
				dnBtn.addEventListener('click', () => {
					const tmp = model.unions[idx + 1];
					model.unions[idx + 1] = model.unions[idx];
					model.unions[idx] = tmp;
					textEditedManually = false;
					renderUnions();
				});
				const delBtn = element('button', 'data-tool-btn', '×');
				delBtn.type = 'button';
				delBtn.addEventListener('click', () => {
					model.unions.splice(idx, 1);
					textEditedManually = false;
					renderUnions();
				});
				actions.append(tplBtn, upBtn, dnBtn, delBtn);
				head.append(left, actions);

				const ta = document.createElement('textarea');
				ta.className = 'dl-query-textarea qb-union-textarea';
				ta.spellcheck = false;
				ta.value = u.rawQuery || '';
				ta.placeholder = 'ВЫБРАТЬ\n\tПоле КАК Поле\nИЗ\n\tТаблица КАК Таблица';
				ta.addEventListener('input', () => {
					textEditedManually = false;
					u.rawQuery = ta.value;
				});
				card.append(head, ta);
				unionsList.append(card);
			});
		};

		const renderIndexes = () => {
			if (!indexAvailList || !indexFieldsList) { return; }
			if (!Array.isArray(model.indexByFields)) { model.indexByFields = []; }
			indexAvailList.textContent = '';
			indexFieldsList.textContent = '';
			const candidates = collectCandidateFieldNames();
			if (candidates.length === 0) {
				indexAvailList.append(element('div', 'empty-note', 'Выберите таблицы или поля на первой вкладке'));
			} else {
				for (const name of candidates) {
					const row = element('div', 'qb-node-row');
					const chk = document.createElement('input');
					chk.type = 'checkbox';
					chk.checked = model.indexByFields.includes(name);
					chk.addEventListener('change', () => {
						textEditedManually = false;
						if (chk.checked) {
							if (!model.indexByFields.includes(name)) { model.indexByFields.push(name); }
						} else {
							model.indexByFields = model.indexByFields.filter((x) => x !== name);
						}
						renderIndexes();
					});
					row.append(chk, element('span', null, name));
					indexAvailList.append(row);
				}
			}

			if (model.indexByFields.length === 0) {
				indexFieldsList.append(element('div', 'empty-note', 'Поля индексации не выбраны'));
			} else {
				model.indexByFields.forEach((fld, idx) => {
					const row = element('div', 'qb-node-row');
					row.append(element('span', null, fld));
					const right = element('div', 'dl-mini-actions');
					right.style.marginLeft = 'auto';
					const up = element('button', 'data-tool-btn', '↑');
					up.type = 'button';
					up.disabled = idx === 0;
					up.addEventListener('click', () => {
						const tmp = model.indexByFields[idx - 1];
						model.indexByFields[idx - 1] = model.indexByFields[idx];
						model.indexByFields[idx] = tmp;
						textEditedManually = false;
						renderIndexes();
					});
					const del = element('button', 'data-tool-btn', '×');
					del.type = 'button';
					del.addEventListener('click', () => {
						model.indexByFields.splice(idx, 1);
						textEditedManually = false;
						renderIndexes();
					});
					right.append(up, del);
					row.append(right);
					indexFieldsList.append(row);
				});
			}
		};

		const renderTotals = () => {
			if (!totalsAggBody || !totalsByList) { return; }
			if (!model.totals) { model.totals = { aggregates: [], byFields: [], overall: false }; }
			if (totalsOverall) { totalsOverall.checked = Boolean(model.totals.overall); }

			totalsAggBody.textContent = '';
			model.totals.aggregates.forEach((agg, idx) => {
				const tr = document.createElement('tr');
				const tdE = document.createElement('td');
				const inpE = document.createElement('input');
				inpE.type = 'text';
				inpE.value = agg.expression || '';
				inpE.placeholder = 'СУММА(Сумма)';
				inpE.addEventListener('input', () => {
					textEditedManually = false;
					agg.expression = inpE.value;
				});
				tdE.append(inpE);

				const tdA = document.createElement('td');
				const inpA = document.createElement('input');
				inpA.type = 'text';
				inpA.value = agg.alias || '';
				inpA.placeholder = 'Сумма';
				inpA.addEventListener('input', () => {
					textEditedManually = false;
					agg.alias = inpA.value;
				});
				tdA.append(inpA);

				const tdD = document.createElement('td');
				const del = element('button', 'data-tool-btn', '×');
				del.type = 'button';
				del.addEventListener('click', () => {
					model.totals.aggregates.splice(idx, 1);
					textEditedManually = false;
					renderTotals();
				});
				tdD.append(del);
				tr.append(tdE, tdA, tdD);
				totalsAggBody.append(tr);
			});

			totalsByList.textContent = '';
			const candidates = collectCandidateFieldNames();
			const combined = [...candidates];
			for (const bf of model.totals.byFields) {
				if (!combined.includes(bf)) { combined.push(bf); }
			}
			if (combined.length === 0) {
				totalsByList.append(element('div', 'empty-note', 'Добавьте поля запроса или нажмите «+ Поле группировки»'));
				return;
			}
			for (const name of combined) {
				const row = element('div', 'qb-node-row');
				const chk = document.createElement('input');
				chk.type = 'checkbox';
				chk.checked = model.totals.byFields.includes(name);
				chk.addEventListener('change', () => {
					textEditedManually = false;
					if (chk.checked) {
						if (!model.totals.byFields.includes(name)) { model.totals.byFields.push(name); }
					} else {
						model.totals.byFields = model.totals.byFields.filter((x) => x !== name);
					}
					renderTotals();
				});
				row.append(chk, element('span', null, name));
				totalsByList.append(row);
			}
		};

		const renderBatchTab = () => {
			if (!batchListBody) { return; }
			batchListBody.textContent = '';
			batches.forEach((b, idx) => {
				const tr = document.createElement('tr');
				if (idx === activeBatchIdx) { tr.style.background = 'var(--vscode-list-activeSelectionBackground, rgba(0, 120, 212, 0.2))'; }
				const tdIdx = document.createElement('td');
				tdIdx.textContent = String(idx + 1);

				const tdKind = document.createElement('td');
				const sel = document.createElement('select');
				for (const pair of [['select', 'Обычный'], ['into', 'ПОМЕСТИТЬ ВТ'], ['destroy', 'УНИЧТОЖИТЬ ВТ']]) {
					const opt = document.createElement('option');
					opt.value = pair[0];
					opt.textContent = pair[1];
					sel.append(opt);
				}
				sel.value = b.destroyTempTableName ? 'destroy' : (b.tempTableName ? 'into' : 'select');
				sel.addEventListener('change', () => {
					textEditedManually = false;
					if (sel.value === 'select') {
						b.tempTableName = '';
						b.destroyTempTableName = '';
					} else if (sel.value === 'into') {
						b.destroyTempTableName = '';
						if (!b.tempTableName) { b.tempTableName = 'ВТ_Данные' + (idx + 1); }
					} else {
						b.tempTableName = '';
						if (!b.destroyTempTableName) {
							const activeVts = getActiveTempTables(idx);
							b.destroyTempTableName = activeVts.length > 0 ? activeVts[0].name : 'ВТ_Данные';
						}
					}
					renderBatchControls();
					renderBatchTab();
					renderDbTree();
					renderQueryTabSidebars();
				});
				tdKind.append(sel);

				const tdVt = document.createElement('td');
				const vtKind = sel.value;
				if (vtKind !== 'select') {
					const inp = document.createElement('input');
					inp.type = 'text';
					inp.value = vtKind === 'destroy' ? (b.destroyTempTableName || '') : (b.tempTableName || '');
					inp.placeholder = 'ИмяВТ';
					inp.addEventListener('input', () => {
						textEditedManually = false;
						if (vtKind === 'destroy') { b.destroyTempTableName = inp.value; }
						else { b.tempTableName = inp.value; }
						renderBatchControls();
						renderDbTree();
					});
					tdVt.append(inp);
				} else {
					tdVt.textContent = '—';
				}

				const tdSum = document.createElement('td');
				if (b.destroyTempTableName) {
					tdSum.textContent = `УНИЧТОЖИТЬ ${b.destroyTempTableName}`;
				} else {
					const tblNames = (b.tables || []).map((t) => t.table).join(', ');
					tdSum.textContent = tblNames ? `${tblNames} (полей: ${(b.fields || []).length})` : `Полей: ${(b.fields || []).length}`;
				}

				const tdGo = document.createElement('td');
				const btn = element('button', 'data-tool-btn', idx === activeBatchIdx ? 'Активен' : 'Открыть');
				btn.type = 'button';
				btn.addEventListener('click', () => {
					selectBatch(idx);
				});
				tdGo.append(btn);

				tr.append(tdIdx, tdKind, tdVt, tdSum, tdGo);
				batchListBody.append(tr);
			});
		};

		const renderQueryDbTree = () => {
			if (!queryDbTree) { return; }
			queryDbTree.textContent = '';
			const q = (queryDbSearch ? queryDbSearch.value : '').trim().toLowerCase();
			const tempTables = getActiveTempTables(batches.length).filter((t) => !q || t.name.toLowerCase().includes(q));
			if (tempTables.length > 0) {
				const hdr = element('div', 'qb-node-row');
				hdr.append(element('span', 'qb-node-toggle', '▾'), element('span', null, 'Временные таблицы'));
				queryDbTree.append(hdr);
				for (const vt of tempTables) {
					const tRow = element('div', 'qb-node-row');
					tRow.style.paddingLeft = '16px';
					tRow.append(element('span', 'qb-node-toggle', '◆'), element('span', null, vt.name));
					tRow.title = 'Двойной клик — вставить в текст запроса';
					tRow.addEventListener('dblclick', () => insertTextAtCursor(fullQueryText, vt.name));
					queryDbTree.append(tRow);
					for (const fName of vt.fields) {
						const fRow = element('div', 'qb-node-row');
						fRow.style.paddingLeft = '30px';
						fRow.append(element('span', 'qb-node-toggle', '·'), element('span', null, fName));
						fRow.addEventListener('dblclick', () => insertTextAtCursor(fullQueryText, fName));
						queryDbTree.append(fRow);
					}
				}
			}
			for (const cat of dbCatalog) {
				const tables = (cat.tables || []).filter((t) =>
					!q ||
					(t.name || '').toLowerCase().includes(q) ||
					(t.synonym || '').toLowerCase().includes(q) ||
					(t.queryTable || '').toLowerCase().includes(q)
				);
				if (tables.length === 0 && q) { continue; }
				const catKey = 'q:' + (cat.id || cat.label);
				const isCatExp = Boolean(q) || expandedCats.has(catKey);
				const cRow = element('div', 'qb-node-row');
				cRow.append(element('span', 'qb-node-toggle', isCatExp ? '▾' : '▸'), element('span', null, cat.label || cat.id));
				cRow.addEventListener('click', () => {
					if (expandedCats.has(catKey)) { expandedCats.delete(catKey); }
					else { expandedCats.add(catKey); }
					renderQueryDbTree();
				});
				queryDbTree.append(cRow);
				if (!isCatExp) { continue; }
				for (const tbl of tables) {
					const tblKey = 'q:' + tbl.queryTable;
					const isTblExp = expandedDbTables.has(tblKey);
					const tRow = element('div', 'qb-node-row');
					tRow.style.paddingLeft = '16px';
					const tw = element('span', 'qb-node-toggle', isTblExp ? '▾' : '▸');
					tw.addEventListener('click', (ev) => {
						ev.stopPropagation();
						if (expandedDbTables.has(tblKey)) { expandedDbTables.delete(tblKey); }
						else {
							expandedDbTables.add(tblKey);
							ensureFieldsLoaded(tbl.queryTable);
						}
						renderQueryDbTree();
					});
					tRow.append(tw, element('span', null, tbl.name));
					tRow.title = 'Двойной клик — вставить имя таблицы';
					tRow.addEventListener('dblclick', () => insertTextAtCursor(fullQueryText, `${tbl.queryTable} КАК ${tbl.name}`));
					queryDbTree.append(tRow);
					if (isTblExp) {
						for (const f of tableFieldsCache.get(tbl.queryTable) || []) {
							if (f.isTabularSection) { continue; }
							const fRow = element('div', 'qb-node-row');
							fRow.style.paddingLeft = '30px';
							fRow.append(element('span', 'qb-node-toggle', '·'), element('span', null, f.name));
							fRow.addEventListener('dblclick', () => insertTextAtCursor(fullQueryText, `${tbl.name}.${f.name}`));
							queryDbTree.append(fRow);
						}
					}
				}
			}
		};

		const renderQueryParams = (params) => {
			if (!queryParamsList) { return; }
			queryParamsList.textContent = '';
			const list = Array.isArray(params) ? params : extractParamsFromTextLocal(fullQueryText ? fullQueryText.value : '');
			if (list.length === 0) {
				queryParamsList.append(element('div', 'empty-note', 'Параметры (&...) не найдены'));
				return;
			}
			for (const p of list) {
				const row = element('div', 'qb-node-row');
				row.append(element('span', 'qb-node-toggle', '&'), element('span', null, p));
				row.title = 'Двойной клик — вставить &' + p;
				row.addEventListener('dblclick', () => insertTextAtCursor(fullQueryText, '&' + p));
				queryParamsList.append(row);
			}
		};

		const renderQueryFunctions = () => {
			if (!queryFunctionsList) { return; }
			queryFunctionsList.textContent = '';
			const q = (funcSearch ? funcSearch.value : '').trim().toLowerCase();
			if (qlFunctions.length === 0) {
				queryFunctionsList.append(element('div', 'empty-note', 'Справочник функций недоступен'));
				return;
			}
			for (const cat of qlFunctions) {
				const items = (cat.items || []).filter((fn) =>
					!q ||
					(fn.name || '').toLowerCase().includes(q) ||
					(fn.template || '').toLowerCase().includes(q) ||
					(fn.hint || '').toLowerCase().includes(q)
				);
				if (items.length === 0) { continue; }
				const det = document.createElement('details');
				det.open = true;
				const sum = document.createElement('summary');
				sum.className = 'qb-func-cat-title';
				sum.textContent = cat.label || cat.id;
				det.append(sum);
				for (const fn of items) {
					const row = element('div', 'qb-func-item');
					row.title = 'Двойной клик — вставить шаблон в позицию курсора';
					row.append(element('div', 'qb-func-name', fn.template));
					row.append(element('div', 'qb-func-hint', fn.hint));
					row.addEventListener('dblclick', () => {
						insertTextAtCursor(lastActiveEditor || fullQueryText || previewText, fn.template);
					});
					det.append(row);
				}
				queryFunctionsList.append(det);
			}
		};

		const renderQueryTabSidebars = () => {
			renderQueryDbTree();
			if (queryBatchesList) {
				queryBatchesList.textContent = '';
				batches.forEach((b, idx) => {
					const row = element('div', 'qb-node-row' + (idx === activeBatchIdx ? ' is-selected' : ''));
					row.append(element('span', null, batchTitleLabel(b, idx)));
					row.addEventListener('click', () => {
						selectBatch(idx);
					});
					queryBatchesList.append(row);
				});
			}
			renderQueryParams(extractParamsFromTextLocal(fullQueryText ? fullQueryText.value : (previewText ? previewText.value : '')));
			renderQueryFunctions();
		};

		const formatSetsToText = (sets) =>
			Array.isArray(sets) ? sets.map((s) => (Array.isArray(s) ? s.join(', ') : '')).join('\n') : '';

		const parseSetsFromText = (text) =>
			String(text || '')
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean)
				.map((line) => line.split(',').map((s) => s.trim()).filter(Boolean))
				.filter((arr) => arr.length > 0);

		const stripCharClauses = () => {
			if (!Array.isArray(model.dcsClauses)) { return; }
			model.dcsClauses = model.dcsClauses.filter((c) => c.kind !== 'CHARACTERISTICS');
		};

		const renderDcsTab = () => {
			if (dcsAdditiveUnion) {
				dcsAdditiveUnion.checked = Boolean(model.isAdditiveUnion);
			}
			if (dcsGroupingSetsInput) {
				dcsGroupingSetsInput.value = formatSetsToText(model.groupingSets);
			}
			if (dcsIndexSetsInput) {
				dcsIndexSetsInput.value = formatSetsToText(model.indexSets);
			}
			if (!dcsClausesBody) { return; }
			dcsClausesBody.textContent = '';
			if (!Array.isArray(model.dcsClauses)) { model.dcsClauses = []; }
			model.dcsClauses.forEach((cl, idx) => {
				if (cl.kind === 'CHARACTERISTICS') { return; }
				const tr = document.createElement('tr');
				const tdKind = document.createElement('td');
				const sel = document.createElement('select');
				for (const pair of [
					['SELECT', 'ВЫБРАТЬ'],
					['WHERE', 'ГДЕ'],
					['JOIN', 'СОЕДИНЕНИЕ'],
					['ORDER', 'УПОРЯДОЧИТЬ'],
					['TOTALS', 'ИТОГИ'],
					['OTHER', 'ДРУГОЕ'],
				]) {
					const opt = document.createElement('option');
					opt.value = pair[0];
					opt.textContent = pair[1];
					if (cl.kind === pair[0]) { opt.selected = true; }
					sel.append(opt);
				}
				sel.addEventListener('change', () => {
					cl.kind = sel.value;
					textEditedManually = false;
				});
				tdKind.append(sel);

				const tdText = document.createElement('td');
				const ta = document.createElement('textarea');
				ta.className = 'dl-query-textarea qb-dcs-clause-ta';
				ta.spellcheck = false;
				ta.value = cl.rawText || '';
				ta.placeholder = 'ГДЕ Ссылка = &Ссылка';
				ta.addEventListener('input', () => {
					cl.rawText = ta.value;
					textEditedManually = false;
				});
				tdText.append(ta);

				const tdDel = document.createElement('td');
				const delBtn = element('button', 'data-tool-btn', '×');
				delBtn.type = 'button';
				delBtn.addEventListener('click', () => {
					model.dcsClauses.splice(idx, 1);
					textEditedManually = false;
					renderDcsTab();
				});
				tdDel.append(delBtn);

				tr.append(tdKind, tdText, tdDel);
				dcsClausesBody.append(tr);
			});
		};

		const renderCharacteristicsTab = () => {
			if (!charsList) { return; }
			charsList.textContent = '';
			if (!Array.isArray(model.dcsCharacteristics)) { model.dcsCharacteristics = []; }
			if (model.dcsCharacteristics.length === 0) {
				charsList.append(element('div', 'empty-note', 'Характеристики не настроены. Нажмите «+ Добавить характеристику».'));
				return;
			}
			model.dcsCharacteristics.forEach((ch, idx) => {
				const card = element('div', 'qb-union-card');
				const head = element('div', 'qb-union-head');
				head.append(element('span', 'dl-section-title', `Характеристика #${idx + 1}`));
				const delBtn = element('button', 'data-tool-btn', '×');
				delBtn.type = 'button';
				delBtn.addEventListener('click', () => {
					model.dcsCharacteristics.splice(idx, 1);
					stripCharClauses();
					textEditedManually = false;
					renderCharacteristicsTab();
				});
				head.append(delBtn);
				card.append(head);

				const grid = element('div', 'qb-char-grid');
				const addInput = (labelText, prop, placeholder) => {
					const lbl = element('label', 'dl-field-row');
					lbl.append(element('span', 'dl-field-label', labelText));
					const inp = document.createElement('input');
					inp.type = 'text';
					inp.value = ch[prop] || '';
					inp.placeholder = placeholder || '';
					inp.addEventListener('input', () => {
						ch[prop] = inp.value;
						stripCharClauses();
						textEditedManually = false;
					});
					lbl.append(inp);
					grid.append(lbl);
				};
				addInput('Вид характеристик (ТИП)', 'typeName', 'ПланВидовХарактеристик.ДополнительныеРеквизиты');
				addInput('Список видов (ВИДЫХАРАКТЕРИСТИК)', 'valuesQuery', 'Справочник.НаборСвойств');
				addInput('Поле ключа (ПОЛЕКЛЮЧА)', 'idField', 'Ссылка');
				addInput('Поле имени (ПОЛЕИМЕНИ)', 'nameField', 'Наименование');
				addInput('Поле типа значения (ПОЛЕТИПАЗНАЧЕНИЯ)', 'valueTypeField', 'ТипЗначения');
				addInput('Таблица значений (ЗНАЧЕНИЯХАРАКТЕРИСТИК)', 'valuesSource', 'РегистрСведений.ЗначенияСвойств');
				addInput('Поле объекта (ПОЛЕОБЪЕКТА)', 'objectField', 'Объект');
				addInput('Поле вида (ПОЛЕВИДА)', 'typeField', 'Свойство');
				addInput('Поле значения (ПОЛЕЗНАЧЕНИЯ)', 'valueField', 'Значение');
				card.append(grid);
				charsList.append(card);
			});
		};

		const requestBuildQuery = (forApply, forTransfer) => {
			pendingApplyClose = Boolean(forApply);
			pendingTransferToTab = Boolean(forTransfer);
			model.isDcsMode = isDcsMode;
			for (const b of batches) {
				b.isDcsMode = isDcsMode;
			}
			if (supportsBatches) {
				vscode.postMessage({ type: 'buildQueryBatchesFromAst', batches });
			} else {
				vscode.postMessage({ type: 'buildQueryFromAst', queryModel: model });
			}
		};

		const renderAll = () => {
			renderBatchControls();
			renderDbTree();
			renderSelectedTables();
			renderSelectedFields();
			renderLinks();
			renderGrouping();
			renderConditions();
			renderExtra();
			renderOrder();
			renderUnions();
			renderIndexes();
			renderTotals();
			renderDcsTab();
			renderCharacteristicsTab();
			renderBatchTab();
			renderQueryTabSidebars();
		};

		const syncManualTextToAst = (rawText, preserveManualFlag) => {
			const textStr = String(rawText || '');
			const trimmed = textStr.trim();
			if (!preserveManualFlag) {
				textEditedManually = false;
				manualTextSource = null;
				lastSyncedManualText = null;
			} else if (lastSyncedManualText === textStr) {
				return;
			}
			lastSyncedManualText = textStr;
			if (!trimmed) {
				batches = [createEmptyModel()];
				activeBatchIdx = 0;
				model = batches[0];
				selectedSelTableIdx = -1;
				selectedSelTableField = null;
				selectedOutFieldIdx = -1;
				renderAll();
				return;
			}
			vscode.postMessage({
				type: supportsBatches ? 'parseQueryBatchesToAst' : 'parseQueryToAst',
				queryText: trimmed,
				isDcsMode: isDcsMode,
			});
		};

		const switchTab = (tabName) => {
			const prevTab = activeTab;
			if (prevTab === 'query' && tabName !== 'query' && textEditedManually && fullQueryText) {
				syncManualTextToAst(fullQueryText.value, true);
			}
			activeTab = tabName;
			if (tabsWrap) {
				for (const btn of tabsWrap.querySelectorAll('.dl-tab')) {
					btn.classList.toggle('is-active', btn.dataset.qbTab === tabName);
				}
			}
			for (const [k, el] of Object.entries(tabPanels)) {
				if (el) { el.classList.toggle('hidden', k !== tabName); }
			}
			if (tabName === 'query') {
				lastActiveEditor = fullQueryText || lastActiveEditor;
				if (!textEditedManually) {
					requestBuildQuery(false);
				} else {
					if (fullQueryText && manualTextSource === 'preview' && previewText) {
						fullQueryText.value = previewText.value;
					}
					renderQueryTabSidebars();
				}
			}
		};

		const syncModeTabs = () => {
			if (tabsWrap) {
				for (const btn of tabsWrap.querySelectorAll('.dl-tab')) {
					const t = btn.dataset.qbTab;
					if (t === 'totals') {
						btn.classList.toggle('hidden', isDcsMode);
					} else if (t === 'dcs' || t === 'characteristics') {
						btn.classList.toggle('hidden', !isDcsMode);
					}
				}
			}
			if (isDcsMode && activeTab === 'totals') {
				switchTab('tables');
			} else if (!isDcsMode && (activeTab === 'dcs' || activeTab === 'characteristics')) {
				switchTab('tables');
			}
			if (openInTabBtn) {
				openInTabBtn.classList.toggle('hidden', !showOpenInTab);
			}
			if (closeBtn && isStandalone) {
				closeBtn.classList.toggle('hidden', !isModalFrame);
			}
		};

		if (tabsWrap) {
			tabsWrap.addEventListener('click', (ev) => {
				const btn = ev.target && ev.target.closest ? ev.target.closest('.dl-tab') : null;
				if (btn && btn.dataset.qbTab) { switchTab(btn.dataset.qbTab); }
			});
		}
		if (dbSearch) { dbSearch.addEventListener('input', renderDbTree); }
		if (addTableBtn) {
			addTableBtn.addEventListener('click', () => {
				if (selectedDbItem) {
					addQueryTable(selectedDbItem.queryTable, selectedDbItem.defaultAlias);
				}
			});
		}
		if (removeTableBtn) {
			removeTableBtn.addEventListener('click', () => {
				if (selectedSelTableIdx >= 0 && selectedSelTableIdx < model.tables.length) {
					const removed = model.tables.splice(selectedSelTableIdx, 1)[0];
					model.fields = model.fields.filter((f) => !f.expression.startsWith(removed.alias + '.'));
					selectedSelTableIdx = Math.min(selectedSelTableIdx, model.tables.length - 1);
					selectedSelTableField = null;
					textEditedManually = false;
					renderAll();
				}
			});
		}
		if (clearTablesBtn) {
			clearTablesBtn.addEventListener('click', () => {
				model.tables = [];
				model.joins = [];
				model.fields = [];
				model.groupByFields = [];
				selectedSelTableIdx = -1;
				selectedSelTableField = null;
				textEditedManually = false;
				renderAll();
			});
		}
		if (editAliasBtn) {
			editAliasBtn.addEventListener('click', () => {
				const tbl = model.tables[selectedSelTableIdx];
				if (!tbl) { return; }
				const next = window.prompt('Псевдоним таблицы:', tbl.alias);
				if (!next || !next.trim() || next.trim() === tbl.alias) { return; }
				const oldAlias = tbl.alias;
				const newAlias = next.trim();
				tbl.alias = newAlias;
				for (const f of model.fields) {
					if (f.expression.startsWith(oldAlias + '.')) {
						f.expression = newAlias + '.' + f.expression.slice(oldAlias.length + 1);
					}
				}
				textEditedManually = false;
				renderAll();
			});
		}
		if (addFieldBtn) {
			addFieldBtn.addEventListener('click', () => {
				if (selectedSelTableField) {
					addOutField(selectedSelTableField.tableAlias + '.' + selectedSelTableField.fieldName, selectedSelTableField.fieldName);
				} else if (selectedDbItem && selectedDbItem.kind === 'field') {
					let existing = model.tables.find((t) => t.table === selectedDbItem.queryTable);
					if (!existing) {
						addQueryTable(selectedDbItem.queryTable, selectedDbItem.defaultAlias);
						existing = model.tables[model.tables.length - 1];
					}
					addOutField(existing.alias + '.' + selectedDbItem.fieldName, selectedDbItem.fieldName);
				}
			});
		}
		if (addAllFieldsBtn) {
			addAllFieldsBtn.addEventListener('click', () => {
				const tbl = model.tables[selectedSelTableIdx];
				if (!tbl) { return; }
				const vtDef = findTempTableDef(tbl.table);
				const fields = vtDef ? vtDef.fields.map((name) => ({ name })) : (tableFieldsCache.get(tbl.table) || []);
				for (const f of fields) {
					addOutField(tbl.alias + '.' + f.name, f.name);
				}
			});
		}
		if (removeFieldBtn) {
			removeFieldBtn.addEventListener('click', () => {
				if (selectedOutFieldIdx >= 0 && selectedOutFieldIdx < model.fields.length) {
					model.fields.splice(selectedOutFieldIdx, 1);
					selectedOutFieldIdx = Math.min(selectedOutFieldIdx, model.fields.length - 1);
					textEditedManually = false;
					renderSelectedFields();
				}
			});
		}
		if (clearFieldsBtn) {
			clearFieldsBtn.addEventListener('click', () => {
				model.fields = [];
				selectedOutFieldIdx = -1;
				textEditedManually = false;
				renderSelectedFields();
			});
		}
		if (addCustomFieldBtn) {
			addCustomFieldBtn.addEventListener('click', () => {
				const expr = window.prompt('Выражение поля:', '');
				if (!expr || !expr.trim()) { return; }
				const alias = window.prompt('Псевдоним (КАК):', 'Поле1');
				addOutField(expr.trim(), (alias || '').trim());
			});
		}
		if (editFieldBtn) {
			editFieldBtn.addEventListener('click', () => {
				const f = model.fields[selectedOutFieldIdx];
				if (!f) { return; }
				const expr = window.prompt('Выражение поля:', f.expression);
				if (expr === null || !expr.trim()) { return; }
				const alias = window.prompt('Псевдоним (КАК):', f.alias || '');
				f.expression = expr.trim();
				if (alias !== null) { f.alias = alias.trim(); }
				textEditedManually = false;
				renderSelectedFields();
			});
		}
		if (fieldUpBtn) {
			fieldUpBtn.addEventListener('click', () => {
				if (selectedOutFieldIdx > 0) {
					const tmp = model.fields[selectedOutFieldIdx - 1];
					model.fields[selectedOutFieldIdx - 1] = model.fields[selectedOutFieldIdx];
					model.fields[selectedOutFieldIdx] = tmp;
					selectedOutFieldIdx -= 1;
					textEditedManually = false;
					renderSelectedFields();
				}
			});
		}
		if (fieldDownBtn) {
			fieldDownBtn.addEventListener('click', () => {
				if (selectedOutFieldIdx >= 0 && selectedOutFieldIdx + 1 < model.fields.length) {
					const tmp = model.fields[selectedOutFieldIdx + 1];
					model.fields[selectedOutFieldIdx + 1] = model.fields[selectedOutFieldIdx];
					model.fields[selectedOutFieldIdx] = tmp;
					selectedOutFieldIdx += 1;
					textEditedManually = false;
					renderSelectedFields();
				}
			});
		}
		if (delFieldBtn) {
			delFieldBtn.addEventListener('click', () => {
				if (selectedOutFieldIdx >= 0 && selectedOutFieldIdx < model.fields.length) {
					model.fields.splice(selectedOutFieldIdx, 1);
					selectedOutFieldIdx = Math.min(selectedOutFieldIdx, model.fields.length - 1);
					textEditedManually = false;
					renderSelectedFields();
				}
			});
		}
		if (linkAddBtn) {
			linkAddBtn.addEventListener('click', () => {
				const l = model.tables[0] ? model.tables[0].alias : '';
				const r = model.tables[1] ? model.tables[1].alias : l;
				model.joins.push({ leftTable: l, rightTable: r, joinType: 'LEFT', condition: l && r ? `${l}.Ссылка = ${r}.Ссылка` : '' });
				textEditedManually = false;
				renderLinks();
			});
		}
		if (condAddBtn) {
			condAddBtn.addEventListener('click', () => {
				const defField = model.fields[0] ? model.fields[0].expression : '';
				const rawExpr = defField ? `${defField} = &Параметр` : '';
				model.conditions.push({ active: true, field: defField, operator: '=', value: '&Параметр', raw: rawExpr });
				textEditedManually = false;
				renderConditions();
			});
		}
		if (orderAddBtn) {
			orderAddBtn.addEventListener('click', () => {
				const defField = model.fields[0] ? (model.fields[0].alias || model.fields[0].expression) : '';
				model.orderBy.push({ field: defField, direction: 'ASC' });
				textEditedManually = false;
				renderOrder();
			});
		}
		if (extraDistinct) {
			extraDistinct.addEventListener('change', () => {
				textEditedManually = false;
				model.options = Object.assign({}, model.options, { distinct: extraDistinct.checked });
			});
		}
		if (extraAllowed) {
			extraAllowed.addEventListener('change', () => {
				textEditedManually = false;
				model.options = Object.assign({}, model.options, { allowed: extraAllowed.checked });
			});
		}
		if (extraTopEnabled && extraTopN) {
			extraTopEnabled.addEventListener('change', () => {
				textEditedManually = false;
				extraTopN.disabled = !extraTopEnabled.checked;
				if (!extraTopEnabled.checked) {
					model.options = Object.assign({}, model.options, { topCount: undefined });
				} else {
					const v = Number(extraTopN.value) || 100;
					extraTopN.value = String(v);
					model.options = Object.assign({}, model.options, { topCount: v });
				}
			});
			extraTopN.addEventListener('input', () => {
				textEditedManually = false;
				const n = Math.max(1, Math.floor(Number(extraTopN.value) || 0));
				model.options = Object.assign({}, model.options, { topCount: n > 0 ? n : undefined });
			});
		}
		const addNewBatch = (kind) => {
			const next = createEmptyModel();
			if (kind === 'destroy') {
				const activeVts = getActiveTempTables(batches.length);
				next.destroyTempTableName = activeVts.length > 0 ? activeVts[0].name : 'ВТ_Данные';
			}
			batches.push(next);
			textEditedManually = false;
			selectBatch(batches.length - 1);
		};
		const deleteCurrentBatch = () => {
			if (batches.length <= 1) { return; }
			batches.splice(activeBatchIdx, 1);
			textEditedManually = false;
			selectBatch(Math.min(activeBatchIdx, batches.length - 1));
		};
		const moveCurrentBatch = (dir) => {
			const targetIdx = activeBatchIdx + dir;
			if (targetIdx < 0 || targetIdx >= batches.length) { return; }
			const tmp = batches[targetIdx];
			batches[targetIdx] = batches[activeBatchIdx];
			batches[activeBatchIdx] = tmp;
			textEditedManually = false;
			selectBatch(targetIdx);
		};

		if (activeBatchSelect) {
			activeBatchSelect.addEventListener('change', () => {
				selectBatch(Number(activeBatchSelect.value) || 0);
			});
		}
		if (barAddBatchBtn) { barAddBatchBtn.addEventListener('click', () => addNewBatch('select')); }
		if (barMoveUpBtn) { barMoveUpBtn.addEventListener('click', () => moveCurrentBatch(-1)); }
		if (barMoveDownBtn) { barMoveDownBtn.addEventListener('click', () => moveCurrentBatch(1)); }
		if (barDelBatchBtn) { barDelBatchBtn.addEventListener('click', deleteCurrentBatch); }
		if (batchKindSelect && batchTempTableInput) {
			batchKindSelect.addEventListener('change', () => {
				textEditedManually = false;
				const k = batchKindSelect.value;
				if (k === 'select') {
					model.tempTableName = '';
					model.destroyTempTableName = '';
				} else if (k === 'into') {
					model.destroyTempTableName = '';
					if (!model.tempTableName) { model.tempTableName = 'ВТ_Данные' + (activeBatchIdx + 1); }
				} else {
					model.tempTableName = '';
					if (!model.destroyTempTableName) {
						const vts = getActiveTempTables(activeBatchIdx);
						model.destroyTempTableName = vts.length > 0 ? vts[0].name : 'ВТ_Данные';
					}
				}
				renderBatchControls();
				renderBatchTab();
				renderQueryTabSidebars();
			});
			batchTempTableInput.addEventListener('input', () => {
				textEditedManually = false;
				if (batchKindSelect.value === 'destroy') { model.destroyTempTableName = batchTempTableInput.value; }
				else if (batchKindSelect.value === 'into') { model.tempTableName = batchTempTableInput.value; }
				renderBatchControls();
				renderBatchTab();
			});
		}
		if (batchAddBtn) { batchAddBtn.addEventListener('click', () => addNewBatch('select')); }
		if (batchAddDestroyBtn) { batchAddDestroyBtn.addEventListener('click', () => addNewBatch('destroy')); }
		if (batchUpBtn) { batchUpBtn.addEventListener('click', () => moveCurrentBatch(-1)); }
		if (batchDownBtn) { batchDownBtn.addEventListener('click', () => moveCurrentBatch(1)); }
		if (batchDelBtn) { batchDelBtn.addEventListener('click', deleteCurrentBatch); }

		if (unionAddBtn) {
			unionAddBtn.addEventListener('click', () => {
				if (!Array.isArray(model.unions)) { model.unions = []; }
				model.unions.push({ all: true, rawQuery: 'ВЫБРАТЬ\n\t*\nИЗ\n\tСправочник.Имя КАК Таблица' });
				textEditedManually = false;
				renderUnions();
			});
		}
		if (indexAddBtn) {
			indexAddBtn.addEventListener('click', () => {
				const fld = window.prompt('Поле для индексирования (ИНДЕКСИРОВАТЬ ПО):', '');
				if (!fld || !fld.trim()) { return; }
				if (!Array.isArray(model.indexByFields)) { model.indexByFields = []; }
				if (!model.indexByFields.includes(fld.trim())) {
					model.indexByFields.push(fld.trim());
					textEditedManually = false;
					renderIndexes();
				}
			});
		}
		if (totalsOverall) {
			totalsOverall.addEventListener('change', () => {
				if (!model.totals) { model.totals = { aggregates: [], byFields: [], overall: false }; }
				model.totals.overall = totalsOverall.checked;
				textEditedManually = false;
			});
		}
		if (totalsAggAddBtn) {
			totalsAggAddBtn.addEventListener('click', () => {
				if (!model.totals) { model.totals = { aggregates: [], byFields: [], overall: false }; }
				const firstField = model.fields[0] ? (model.fields[0].alias || model.fields[0].expression) : 'Сумма';
				model.totals.aggregates.push({ expression: `СУММА(${firstField})`, alias: firstField });
				textEditedManually = false;
				renderTotals();
			});
		}
		if (totalsByAddBtn) {
			totalsByAddBtn.addEventListener('click', () => {
				const fld = window.prompt('Поле группировки итогов (ПО):', '');
				if (!fld || !fld.trim()) { return; }
				if (!model.totals) { model.totals = { aggregates: [], byFields: [], overall: false }; }
				if (!model.totals.byFields.includes(fld.trim())) {
					model.totals.byFields.push(fld.trim());
					textEditedManually = false;
					renderTotals();
				}
			});
		}

		if (queryDbSearch) { queryDbSearch.addEventListener('input', renderQueryDbTree); }
		if (funcSearch) { funcSearch.addEventListener('input', renderQueryFunctions); }
		if (fullQueryText) {
			attachSdblHighlight(fullQueryText, { wrapClass: 'sdbl-wrap-full' });
			fullQueryText.addEventListener('focus', () => { lastActiveEditor = fullQueryText; });
			fullQueryText.addEventListener('input', () => {
				textEditedManually = true;
				manualTextSource = 'full';
				lastSyncedManualText = null;
				if (previewText) { previewText.value = fullQueryText.value; }
				renderQueryParams(extractParamsFromTextLocal(fullQueryText.value));
			});
			fullQueryText.addEventListener('blur', () => {
				if (textEditedManually && manualTextSource === 'full') {
					syncManualTextToAst(fullQueryText.value, true);
				}
			});
		}
		if (fullRefreshBtn) {
			fullRefreshBtn.addEventListener('click', () => {
				textEditedManually = false;
				manualTextSource = null;
				lastSyncedManualText = null;
				requestBuildQuery(false);
			});
		}
		if (dcsAdditiveUnion) {
			dcsAdditiveUnion.addEventListener('change', () => {
				model.isAdditiveUnion = dcsAdditiveUnion.checked;
				textEditedManually = false;
				manualTextSource = null;
			});
		}
		if (dcsGroupingSetsInput) {
			dcsGroupingSetsInput.addEventListener('input', () => {
				model.groupingSets = parseSetsFromText(dcsGroupingSetsInput.value);
				textEditedManually = false;
			});
		}
		if (dcsIndexSetsInput) {
			dcsIndexSetsInput.addEventListener('input', () => {
				model.indexSets = parseSetsFromText(dcsIndexSetsInput.value);
				textEditedManually = false;
			});
		}
		if (dcsClauseAddBtn) {
			dcsClauseAddBtn.addEventListener('click', () => {
				if (!Array.isArray(model.dcsClauses)) { model.dcsClauses = []; }
				model.dcsClauses.push({ kind: 'WHERE', rawText: 'ГДЕ ' });
				textEditedManually = false;
				renderDcsTab();
			});
		}
		if (charAddBtn) {
			charAddBtn.addEventListener('click', () => {
				if (!Array.isArray(model.dcsCharacteristics)) { model.dcsCharacteristics = []; }
				model.dcsCharacteristics.push({
					typeName: '',
					valuesQuery: '',
					idField: '',
					nameField: '',
					valueTypeField: '',
				});
				stripCharClauses();
				textEditedManually = false;
				renderCharacteristicsTab();
			});
		}

		if (fullApplyBtn && fullQueryText) {
			fullApplyBtn.addEventListener('click', () => {
				syncManualTextToAst(fullQueryText.value, false);
			});
		}

		if (previewText) {
			attachSdblHighlight(previewText, { wrapClass: 'sdbl-wrap-preview' });
			previewText.addEventListener('focus', () => { lastActiveEditor = previewText; });
			previewText.addEventListener('input', () => {
				textEditedManually = true;
				manualTextSource = 'preview';
				lastSyncedManualText = null;
				if (fullQueryText) { fullQueryText.value = previewText.value; }
				renderQueryParams(extractParamsFromTextLocal(previewText.value));
			});
			previewText.addEventListener('blur', () => {
				if (textEditedManually && manualTextSource === 'preview') {
					syncManualTextToAst(previewText.value, true);
				}
			});
		}
		if (syncFromTextBtn && previewText) {
			syncFromTextBtn.addEventListener('click', () => {
				syncManualTextToAst(previewText.value, false);
			});
		}
		if (previewToggleBtn && previewWrap) {
			previewToggleBtn.addEventListener('click', () => {
				const willShow = previewWrap.classList.contains('hidden');
				previewWrap.classList.toggle('hidden', !willShow);
				if (willShow && !textEditedManually) {
					requestBuildQuery(false);
				} else if (willShow && textEditedManually && previewText && manualTextSource === 'full' && fullQueryText) {
					previewText.value = fullQueryText.value;
				}
			});
		}
		const getCurrentManualQueryText = () => {
			if (manualTextSource === 'full' && fullQueryText) {
				return fullQueryText.value;
			}
			if (manualTextSource === 'preview' && previewText) {
				return previewText.value;
			}
			if (activeTab === 'query' && fullQueryText) {
				return fullQueryText.value;
			}
			if (previewText) {
				return previewText.value;
			}
			if (fullQueryText) {
				return fullQueryText.value;
			}
			return '';
		};
		const emitOpenInTab = (qText) => {
			const transferData = {
				queryText: qText || '',
				isDcsMode: isDcsMode,
				mode: currentMode,
				resultKind: resultKindSelect ? resultKindSelect.value : 'iteration',
				queryVarName: queryVarInput ? (queryVarInput.value || 'Запрос').trim() : 'Запрос',
			};
			const transferCb = onOpenInTabCallback;
			hideModalSilently();
			if (transferCb) {
				transferCb(transferData);
			} else {
				vscode.postMessage(Object.assign({ type: 'openQueryBuilderInTab', payload: transferData }, transferData));
			}
		};
		if (openInTabBtn) {
			openInTabBtn.addEventListener('click', () => {
				if (textEditedManually) {
					emitOpenInTab(getCurrentManualQueryText());
					return;
				}
				requestBuildQuery(false, true);
			});
		}
		if (okBtn) {
			okBtn.addEventListener('click', () => {
				const resultOpts = {
					resultKind: resultKindSelect ? resultKindSelect.value : 'iteration',
					queryVarName: queryVarInput ? (queryVarInput.value || 'Запрос').trim() : 'Запрос',
				};
				if (textEditedManually) {
					const data = {
						queryText: getCurrentManualQueryText(),
						resultKind: resultOpts.resultKind,
						queryVarName: resultOpts.queryVarName,
					};
					const cb = onApplyCallback;
					if (!isStandalone) {
						close();
					}
					if (cb) { cb(data); }
					return;
				}
				requestBuildQuery(true, false);
			});
		}
		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (!isStandalone && modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}
		const isQbTopmostActive = () => {
			if (isStandalone) {
				return true;
			}
			if (!modal || modal.classList.contains('hidden')) {
				return false;
			}
			const myZ = Number(modal.style.zIndex || 0);
			for (const other of document.querySelectorAll('.te-backdrop:not(.hidden)')) {
				if (other !== modal && Number(other.style.zIndex || 0) > myZ) {
					return false;
				}
			}
			return true;
		};
		document.addEventListener('keydown', (ev) => {
			if (!isQbTopmostActive()) { return; }
			if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
				if (okBtn) {
					ev.preventDefault();
					ev.stopPropagation();
					if (typeof ev.stopImmediatePropagation === 'function') {
						ev.stopImmediatePropagation();
					}
					okBtn.click();
				}
				return;
			}
			if (ev.key === 'Escape' && (!isStandalone || isModalFrame)) {
				ev.preventDefault();
				ev.stopPropagation();
				if (typeof ev.stopImmediatePropagation === 'function') {
					ev.stopImmediatePropagation();
				}
				close();
			}
		}, true);

		return {
			open: (opts) => {
				const o = opts || {};
				onApplyCallback = o.onApply || null;
				onOpenInTabCallback = typeof o.onOpenInTab === 'function'
					? o.onOpenInTab
					: (typeof deps.onOpenInTab === 'function' ? deps.onOpenInTab : null);
				if (o.isDcsMode !== undefined) {
					isDcsMode = Boolean(o.isDcsMode);
				} else {
					isDcsMode = Boolean(deps.isDcsMode);
				}
				if (o.showOpenInTab !== undefined) {
					showOpenInTab = Boolean(o.showOpenInTab);
				}
				if (Array.isArray(o.qlFunctions)) {
					qlFunctions = o.qlFunctions;
				}
				currentMode = o.mode || 'literal';
				pendingApplyClose = false;
				pendingTransferToTab = false;
				textEditedManually = false;
				manualTextSource = null;
				lastSyncedManualText = null;
				if (previewWrap) { previewWrap.classList.toggle('hidden', !o.showPreview); }
				if (previewText) { previewText.value = o.queryText || ''; }
				if (fullQueryText) { fullQueryText.value = o.queryText || ''; }
				if (resultOptionsBox) {
					resultOptionsBox.classList.toggle('hidden', o.mode !== 'withResult');
				}
				if (resultKindSelect && o.resultKind) {
					resultKindSelect.value = o.resultKind;
				}
				if (queryVarInput && o.queryVarName) {
					queryVarInput.value = o.queryVarName;
				}
				syncModeTabs();
				switchTab('tables');
				if (dbCatalog.length === 0) {
					vscode.postMessage({ type: 'loadQueryDbCatalog' });
				}
				const initialText = String(o.queryText || '').trim();
				if (initialText) {
					vscode.postMessage({
						type: supportsBatches ? 'parseQueryBatchesToAst' : 'parseQueryToAst',
						queryText: initialText,
						isDcsMode: isDcsMode,
					});
				} else {
					batches = [createEmptyModel()];
					activeBatchIdx = 0;
					model = batches[0];
					selectedSelTableIdx = -1;
					selectedSelTableField = null;
					selectedOutFieldIdx = -1;
					renderAll();
				}
				if (!isStandalone && modal) {
					showModal(modal);
				}
			},
			setQlFunctions: (fns) => {
				qlFunctions = Array.isArray(fns) ? fns : [];
				renderQueryFunctions();
			},
			setDbCatalog: (cat) => {
				dbCatalog = Array.isArray(cat) ? cat : [];
				renderDbTree();
				renderQueryDbTree();
			},
			setTableFields: (queryTable, fields) => {
				loadingTables.delete(queryTable);
				tableFieldsCache.set(queryTable, Array.isArray(fields) ? fields : []);
				renderDbTree();
				renderSelectedTables();
				renderIndexes();
				renderTotals();
				renderQueryDbTree();
			},
			applyParsedModel: (parsed) => {
				const norm = normalizeModel(parsed);
				batches[activeBatchIdx] = norm;
				model = norm;
				selectedSelTableIdx = model.tables.length > 0 ? 0 : -1;
				selectedSelTableField = null;
				selectedOutFieldIdx = model.fields.length > 0 ? 0 : -1;
				for (const tbl of model.tables) {
					expandedSelTables.add(tbl.alias);
					ensureFieldsLoaded(tbl.table);
				}
				renderAll();
			},
			applyParsedBatches: (parsedList, extractedParams) => {
				const list = Array.isArray(parsedList) && parsedList.length > 0
					? parsedList.map((p) => normalizeModel(p))
					: [createEmptyModel()];
				batches = list;
				selectBatch(0);
				if (Array.isArray(extractedParams)) {
					renderQueryParams(extractedParams);
				}
			},
			handleBuiltQuery: (data) => {
				const qText = (data && data.queryText) || '';
				if (previewText) { previewText.value = qText; }
				if (fullQueryText) { fullQueryText.value = qText; }
				if (Array.isArray(data && data.extractedParams)) {
					renderQueryParams(data.extractedParams);
				} else {
					renderQueryParams(extractParamsFromTextLocal(qText));
				}
				if (pendingTransferToTab) {
					pendingTransferToTab = false;
					emitOpenInTab(qText);
					return;
				}
				if (pendingApplyClose) {
					const payload = Object.assign({}, data, {
						resultKind: resultKindSelect ? resultKindSelect.value : 'iteration',
						queryVarName: queryVarInput ? (queryVarInput.value || 'Запрос').trim() : 'Запрос',
					});
					const cb = onApplyCallback;
					if (!isStandalone) {
						close();
					} else {
						pendingApplyClose = false;
					}
					if (cb) { cb(payload); }
				}
			},
		};
	};
})();
