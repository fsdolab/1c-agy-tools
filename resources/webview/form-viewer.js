// Просмотр управляемой формы: дерево элементов, схематичное превью, данные формы и свойства.
// Модель приходит из нативного парсера EDT через сообщение `init`.

(function () {
	'use strict';

	const vscode = acquireVsCodeApi();
	let data = {};

	function syncReadonlyNotice(reason) {
		const notice = document.getElementById('readonlyNotice');
		if (!notice) {
			return;
		}
		if (reason) {
			notice.textContent = reason;
			notice.classList.remove('hidden');
		} else {
			notice.textContent = '';
			notice.classList.add('hidden');
		}
	}
	let content = {};
	// Умолчания раскладки: в файле лежит только изменённое, поэтому пустое свойство берём отсюда.
	let layoutDefaults = {};
	// Без заголовка платформа подписывает поле синонимом реквизита, а не именем элемента.
	let dataPathTitles = {};
	// Типы реквизитов объекта: в модели формы их нет, они приходят из структуры объекта-владельца.
	let dataPathTypes = {};
	// Дерево полей основного реквизита и ссылочных реквизитов формы.
	let ownerAttributeTree = {};
	let canEditAttributes = false;
	const normalizeTypeCatalog = (raw) => ({
		primitives: Array.isArray(raw && raw.primitives) ? raw.primitives : [],
		categories: Array.isArray(raw && raw.categories) ? raw.categories : [],
	});
	const normalizeGlobalCommands = (raw) => ({
		independentSubsystems: Array.isArray(raw && raw.independentSubsystems) ? raw.independentSubsystems : [],
		parameterizedObject: Array.isArray(raw && raw.parameterizedObject) ? raw.parameterizedObject : [],
		parameterizedItems: Array.isArray(raw && raw.parameterizedItems) ? raw.parameterizedItems : [],
	});
	let typeCatalog = normalizeTypeCatalog(undefined);
	let globalCommands = normalizeGlobalCommands(undefined);
	let globalCommandsLoaded = false;
	let typeCatalogRequested = false;
	let globalCommandsRequested = false;
	let commandInterfaceAvailableRequested = false;
	let commandInterfaceAvailableLoaded = false;
	let refreshOpenTypeEditorModal = null;
	let formEventsSpec = [];
	// Кнопку без заголовка платформа подписывает синонимом команды, на которую та ссылается.
	let commandTitles = {};
	// Кнопки этих команд платформа держит у правого края панели: своего выравнивания у них нет.
	let commandsAtRight = new Set();
	// Чем платформа наполнит командную панель самой формы: в файле формы этого набора нет.
	let autoCommandBar = [];
	// Полный список стандартных команд (с признаком onForm) для подвкладки «Стандартные команды».
	let allStandardCommands = [];
	// То же для панели таблицы: набор идёт по виду её данных, а не по главному реквизиту формы.
	let tableCommandBar = {};
	let tableKinds = {};
	let canUndo = false;
	let canRedo = false;
	let lastSelectionScope = 'items';
	let formSearchQuery = '';
	// Набор бывает пустым и у снятого вида: пометку ставим только там, где он не снят вовсе.
	let autoCommandBarKnown = false;
	// Панели самой формы: набор платформы достаётся им, а не панелям таблиц внутри формы.
	const formOwnBars = new Set();
	// Панели и группы кнопок, которым тот же набор достаётся записанным источником команд.
	const formSourceBars = new Set();
	// Панели таблиц: у каждой свой вид данных, по нему и берётся набор.
	const tableBarKinds = new Map();
	// Панель таблицы -> имя самой таблицы: по нему из набора вычитаются записанные кнопками команды.
	const tableBarNames = new Map();
	// Стандартные команды таблицы, которые форма положила своими кнопками: таблица -> имена команд.
	const tablePlacedCommands = new Map();
	// Служебные части таблиц, которые платформа держит в командной панели: панель -> её части.
	const barAdditions = new Map();

	/**
	 * Расширенную подсказку и контекстное меню платформа отдельными элементами
	 * не рисует: в дереве и на превью их нет.
	 */
	const SERVICE_TYPES = new Set(['ExtendedTooltip', 'ContextMenu']);

	/** Служебная часть таблицы -> свойство таблицы, которым платформа задаёт её положение. */
	const ADDITION_LOCATIONS = {
		SearchStringAddition: 'SearchStringLocation',
		ViewStatusAddition: 'ViewStatusLocation',
		SearchControlAddition: 'SearchControlLocation',
	};

	/** Служебные части, у которых в модели есть значение «в командной панели»: там же их «авто». */
	const IN_COMMAND_BAR_ADDITIONS = new Set(['SearchStringAddition', 'SearchControlAddition']);

	/** Часть, которую платформа при «авто» заводит только динамическому списку. */
	const DYNAMIC_LIST_ADDITIONS = new Set(['SearchControlAddition']);

	const TYPE_LABELS = {
		UsualGroup: 'Группа',
		ColumnGroup: 'Группа колонок',
		Pages: 'Страницы',
		Page: 'Страница',
		InputField: 'Поле ввода',
		LabelField: 'Поле надписи',
		LabelDecoration: 'Надпись',
		PictureDecoration: 'Картинка',
		CheckBoxField: 'Поле флажка',
		RadioButtonField: 'Поле переключателя',
		PictureField: 'Поле картинки',
		Table: 'Таблица',
		Button: 'Кнопка',
		ButtonGroup: 'Группа кнопок',
		CommandBar: 'Командная панель',
		AutoCommandBar: 'Командная панель',
		ContextMenu: 'Контекстное меню',
		Popup: 'Подменю',
		ExtendedTooltip: 'Расширенная подсказка',
		SearchStringAddition: 'Строка поиска',
		SearchControlAddition: 'Управление поиском',
		ViewStatusAddition: 'Состояние просмотра',
		SpreadSheetDocumentField: 'Поле табличного документа',
		HTMLDocumentField: 'Поле HTML',
		FormattedDocumentField: 'Поле форматированного документа',
		CalendarField: 'Поле календаря',
		PeriodField: 'Поле периода',
		ProgressBarField: 'Индикатор',
		TrackBarField: 'Полоса регулирования',
		ChartField: 'Поле диаграммы',
		GanttChartField: 'Диаграмма Ганта',
		DendrogramField: 'Дендрограмма',
		GeographicalSchemaField: 'Географическая схема',
		GraphicalSchemaField: 'Графическая схема',
		PlannerField: 'Поле планировщика',
		PDFDocumentField: 'Поле документа PDF',
	};

	/**
	 * Кнопки поля ввода: свойство элемента -> вид кнопки.
	 *
	 * Платформа рисует кнопку, когда свойство включено. Со значением `auto` она решает по типу
	 * поля, а тип модель формы даёт только у реквизитов самой формы: у путей к данным объекта
	 * его нет, поэтому там кнопка по `auto` не появляется.
	 */
	const FIELD_BUTTONS = [
		['ChoiceButton', 'choice'],
		['ChoiceListButton', 'list'],
		['DropListButton', 'list'],
		['CreateButton', 'create'],
		['OpenButton', 'open'],
		['ClearButton', 'clear'],
		['SpinButton', 'spin'],
	];

	/** Кнопка выбора у поля даты выглядит календарём, поэтому у неё свой значок. */
	const FIELD_BUTTON_GLYPHS = {
		choice: '…',
		list: '▾',
		create: '+',
		open: '→',
		clear: '×',
		spin: '⇕',
	};

	const FIELD_BUTTON_TITLES = {
		choice: 'Кнопка выбора',
		calendar: 'Кнопка календаря',
		list: 'Кнопка выбора из списка',
		create: 'Кнопка создания',
		open: 'Кнопка открытия',
		clear: 'Кнопка очистки',
		spin: 'Кнопка регулирования',
	};

	/**
	 * Виды, которые платформа держит по размеру содержимого.
	 *
	 * Надпись и картинка занимают место текста и рисунка, кнопка - заголовка, поэтому свободное
	 * место строки достаётся им только с растяжением, записанным в файле.
	 */
	const CONTENT_SIZED_TYPES = new Set(['Button', 'LabelDecoration', 'PictureDecoration']);

	/**
	 * Виды, которые держат другие элементы.
	 *
	 * Свободное место строки платформа контейнеру со значением «авто» не отдаёт: группа занимает
	 * ровно то место, что нужно её содержимому, сосед идёт сразу за ней, а остаток строки остаётся
	 * в конце. Место контейнеру достаётся только с растяжением, записанным в файле.
	 */
	const CONTAINER_TYPES = new Set([
		'UsualGroup', 'Pages', 'Page', 'ColumnGroup',
		'CommandBar', 'AutoCommandBar', 'ButtonGroup', 'Popup', 'ContextMenu',
	]);

	/**
	 * Ключ хранения положения границ панелей.
	 *
	 * Номер в ключе меняем вместе со способом счёта долей: положение прошлых сеансов посчитано
	 * по-старому и перекосило бы раскладку.
	 */
	const SPLIT_STORAGE_KEY = 'form-viewer.split.2.';
	const PREVIEW_VIEWPORTS = {
		auto: null,
		'1280x1024': { width: 1280, height: 1024 },
		'1366x768': { width: 1366, height: 768 },
		'1920x1080': { width: 1920, height: 1080 },
		'1024x768': { width: 1024, height: 768 },
		'390x844': { width: 390, height: 844 },
	};
	const PREVIEW_SCALES = [0.75, 0.85, 1, 1.25, 1.5];
	const initialWebviewState = (typeof vscode.getState === 'function' ? vscode.getState() : null) || {};
	let previewViewport = typeof initialWebviewState.previewViewport === 'string'
		&& Object.prototype.hasOwnProperty.call(PREVIEW_VIEWPORTS, initialWebviewState.previewViewport)
		? initialWebviewState.previewViewport
		: 'auto';
	let previewScale = PREVIEW_SCALES.includes(Number(initialWebviewState.previewScale))
		? Number(initialWebviewState.previewScale)
		: 1;

	/** Сторона заголовка поля по свойству `TitleLocation`; со значением `Auto` платформа ставит его слева. */
	const TITLE_SIDES = {
		None: 'none',
		Left: 'left',
		Right: 'right',
		Top: 'top',
		Bottom: 'bottom',
	};

	const initialCollapsedAttrs = new Set();

	const state = {
		selected: null,
		collapsed: new Set(),
		collapsedAttrs: initialCollapsedAttrs,
		expandedOwnerNodes: new Set(),
		loadingAttrKeys: new Set(),
		collapsedCmdNodes: new Set(),
		selectedAttr: null,
		selectedFormAttr: null,
		selectedFormCol: null,
		selectedCommand: null,
		selectedParam: null,
		selectedStdCmd: null,
		selectedGlobalCmd: null,
		selectedEvent: null,
		dataTab: 'attributes',
		commandSubtab: 'form',
		dataSearch: '',
		leftTab: 'elements',
		selectedCmi: null,
		cfeFilterModifiedOnly: false,
		cfeShowBaseItems: true,
		/** Открытая закладка каждой группы страниц: ключ группы -> ключ страницы. */
		activePage: new Map(),
	};
	const DEFAULT_CA_COMPARISON_TYPES = [
		'Equal',
		'NotEqual',
		'Less',
		'LessOrEqual',
		'Greater',
		'GreaterOrEqual',
		'Contains',
		'InList',
		'InListByHierarchy',
		'InHierarchy',
		'NotContains',
		'NotInList',
		'NotInListByHierarchy',
		'NotInHierarchy',
		'Filled',
		'NotFilled',
		'BeginsWith',
		'NotBeginsWith',
		'Like',
		'NotLike',
	];
	const CA_COMPARISON_LABELS = {
		Equal: 'Равно (=)',
		NotEqual: 'Не равно (<>)',
		Less: 'Меньше (<)',
		LessOrEqual: 'Меньше или равно (<=)',
		Greater: 'Больше (>)',
		GreaterOrEqual: 'Больше или равно (>=)',
		Contains: 'Содержит',
		InList: 'В списке',
		InListByHierarchy: 'В списке по иерархии',
		InHierarchy: 'В иерархии',
		NotContains: 'Не содержит',
		NotInList: 'Не в списке',
		NotInListByHierarchy: 'Не в списке по иерархии',
		NotInHierarchy: 'Не в иерархии',
		Filled: 'Заполнено',
		NotFilled: 'Не заполнено',
		BeginsWith: 'Начинается с',
		NotBeginsWith: 'Не начинается с',
		Like: 'Подобно',
		NotLike: 'Не подобно',
	};
	let CA_COMPARISON_OPTIONS = DEFAULT_CA_COMPARISON_TYPES;
	const CA_APPEARANCE_PARAMS = [
		{ key: 'ЦветФона', enKey: 'BackColor', label: 'Цвет фона', type: 'color' },
		{ key: 'ЦветТекста', enKey: 'TextColor', label: 'Цвет текста', type: 'color' },
		{ key: 'Шрифт', enKey: 'Font', label: 'Шрифт', type: 'font' },
		{ key: 'Формат', enKey: 'Format', label: 'Формат', type: 'localString' },
		{ key: 'Заголовок', enKey: 'Title', label: 'Заголовок', type: 'localString' },
		{ key: 'Текст', enKey: 'Text', label: 'Текст', type: 'localString' },
		{ key: 'Видимость', enKey: 'Visible', label: 'Видимость', type: 'boolean' },
		{ key: 'Доступность', enKey: 'Enabled', label: 'Доступность', type: 'boolean' },
		{ key: 'ТолькоПросмотр', enKey: 'ReadOnly', label: 'Только просмотр', type: 'boolean' },
		{ key: 'ОтметкаНезаполненного', enKey: 'MarkIncomplete', label: 'Отметка незаполненного', type: 'boolean' },
		{ key: 'ОтметкаОтрицательных', enKey: 'MarkNegatives', label: 'Отметка отрицательных', type: 'boolean' },
		{ key: 'Отображать', enKey: 'Show', label: 'Отображать', type: 'boolean' },
	];
	const STYLE_COLOR_PRESETS = [
		'',
		'style:FieldBackColor',
		'style:FieldTextColor',
		'style:FormBackColor',
		'style:AccentColor',
		'style:NegativeTextColor',
		'style:SpecialTextColor',
		'web:Red',
		'web:Green',
		'web:Blue',
		'web:Yellow',
		'web:LightYellow',
		'web:LightGray',
	];
	function readDcsLocalText(val) {
		if (typeof val === 'string') { return val; }
		if (!val || typeof val !== 'object') { return ''; }
		if (typeof val.text === 'string' && val.text) { return val.text; }
		if (Array.isArray(val.items) && val.items.length > 0) {
			const ru = val.items.find((it) => it && it.lang === 'ru') || val.items[0];
			if (ru && typeof ru.content === 'string') { return ru.content; }
		}
		return typeof val.value === 'string' ? val.value : '';
	}
	function writeDcsLocalString(text) {
		const t = String(text || '');
		return {
			format: 'localString',
			text: t,
			items: t ? [{ lang: 'ru', content: t }] : [],
		};
	}
	function resolvePreviewCssColor(val) {
		const raw = String(val || '').trim();
		if (!raw) { return ''; }
		if (/^#[0-9a-fA-F]{6}$/.test(raw)) { return raw; }
		if (/^rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)$/i.test(raw)) { return raw; }
		if (raw.startsWith('web:')) { return raw.slice(4); }
		const styleMap = {
			'style:NegativeTextColor': '#c62828',
			'style:AccentColor': '#0d6efd',
			'style:SpecialTextColor': '#6f42c1',
			'style:FieldBackColor': '#ffffff',
			'style:FormBackColor': '#f5f5f5',
		};
		return styleMap[raw] || '';
	}
	const refChildrenCache = new Map();
	const CONTAINER_ITEM_TYPES = new Set([
		'UsualGroup',
		'ColumnGroup',
		'ButtonGroup',
		'Pages',
		'Page',
		'Table',
		'CommandBar',
		'AutoCommandBar',
		'Popup',
	]);
	let draggingItemName = null;
	let draggingNodeKey = null;
	let draggingDataAttr = null;
	let draggingCommand = null;
	let modalZCounter = 220;
	const openModalStack = [];

	function showModal(modal) {
		if (!modal) { return; }
		modalZCounter += 10;
		modal.style.zIndex = String(modalZCounter);
		modal.classList.remove('hidden');
		const idx = openModalStack.indexOf(modal);
		if (idx >= 0) { openModalStack.splice(idx, 1); }
		openModalStack.push(modal);
	}

	function hideModal(modal) {
		if (!modal) { return; }
		modal.classList.add('hidden');
		modal.style.zIndex = '';
		const idx = openModalStack.indexOf(modal);
		if (idx >= 0) { openModalStack.splice(idx, 1); }
	}

	const DEFAULT_FORM_ITEM_TYPE_CATALOG = [
		{ kind: 'UsualGroup', label: 'Группа - Обычная группа' },
		{ kind: 'UsualGroupNotVisual', label: 'Группа - Обычная группа без отображения' },
		{ kind: 'Pages', label: 'Группа - Страницы' },
		{ kind: 'Page', label: 'Группа - Страница' },
		{ kind: 'CommandBar', label: 'Группа - Командная панель' },
		{ kind: 'Popup', label: 'Группа - Подменю' },
		{ kind: 'ButtonGroup', label: 'Группа - Группа кнопок' },
		{ kind: 'ColumnGroup', label: 'Группа - Группа колонок' },
		{ kind: 'Fi' + 'eld', label: 'Поле' },
		{ kind: 'Button', label: 'Кнопка' },
		{ kind: 'Table', label: 'Таблица' },
		{ kind: 'LabelDecoration', label: 'Декорация - Надпись' },
		{ kind: 'PictureDecoration', label: 'Декорация - Картинка' },
		{ kind: 'Addition', label: 'Дополнение элемента формы' },
	];
	let formItemTypeCatalog = DEFAULT_FORM_ITEM_TYPE_CATALOG;

	const CHILD_KIND_ALIASES = {
		Button: 'Button',
		CommandBarButton: 'Button',
		UsualButton: 'Button',
		Field: 'Field',
		InputField: 'Field',
		LabelField: 'Field',
		CheckBoxField: 'Field',
		RadioButtonField: 'Field',
		PictureField: 'Field',
		CalendarField: 'Field',
		ProgressBarField: 'Field',
		TrackBarField: 'Field',
		TextDocumentField: 'Field',
		SpreadSheetDocumentField: 'Field',
		SpreadsheetDocumentField: 'Field',
		FormattedDocumentField: 'Field',
		HTMLDocumentField: 'Field',
		PDFDocumentField: 'Field',
		ChartField: 'Field',
		GanttChartField: 'Field',
		DendrogramField: 'Field',
		GraphicalSchemaField: 'Field',
		GeographicalSchemaField: 'Field',
		PlannerField: 'Field',
		PeriodField: 'Field',
		LabelDecoration: 'LabelDecoration',
		Label: 'LabelDecoration',
		PictureDecoration: 'PictureDecoration',
		Picture: 'PictureDecoration',
		Addition: 'Addition',
		SearchStringAddition: 'Addition',
		ViewStatusAddition: 'Addition',
		SearchControlAddition: 'Addition',
	};

	function normalizeChildKind(childKind) {
		const raw = String(childKind || '').trim();
		if (!raw) { return ''; }
		if (formItemTypeCatalog.some((o) => o.kind === raw)) { return raw; }
		return CHILD_KIND_ALIASES[raw] || raw;
	}

	function getAllowedChildKinds(containerType) {
		let allowed;
		if (containerType === 'Table' || containerType === 'ColumnGroup') {
			allowed = new Set(['ColumnGroup', 'Field']);
		} else if (containerType === 'Pages') {
			allowed = new Set(['Page']);
		} else if (
			containerType === 'CommandBar' ||
			containerType === 'AutoCommandBar' ||
			containerType === 'ContextMenu' ||
			containerType === 'Popup' ||
			containerType === 'ButtonGroup' ||
			containerType === 'SearchControlAddition'
		) {
			allowed = new Set(['Popup', 'ButtonGroup', 'Button', 'Addition']);
		} else if (!containerType || containerType === 'Form' || containerType === 'UsualGroup' || containerType === 'Page') {
			allowed = new Set([
				'UsualGroup',
				'UsualGroupNotVisual',
				'Pages',
				'CommandBar',
				'Field',
				'Button',
				'Table',
				'LabelDecoration',
				'PictureDecoration',
				'Addition',
			]);
		} else {
			return [];
		}
		return formItemTypeCatalog.filter((o) => allowed.has(o.kind));
	}

	function canAcceptChildItemType(containerType, childKind) {
		const normalized = normalizeChildKind(childKind);
		if (!normalized) { return false; }
		return getAllowedChildKinds(containerType).some((o) => o.kind === normalized);
	}

	/** Плоский список элементов с ключами пути: ключ переживает перерисовку. */
	function withKeys(items, prefix) {
		return (items || []).map((item, index) => {
			const key = prefix + '/' + index;
			return { item: item, key: key, children: withKeys(item.items, key) };
		});
	}

	let tree = [];

	/**
	 * Типы реквизитов по пути к данным.
	 *
	 * Реквизиты самой формы лежат в её содержимом, а типы за путём `Объект.<Реквизит>` приходят
	 * из структуры объекта-владельца: в модели формы их нет.
	 */
	function attributeTypes() {
		const out = new Map();
		for (const path of Object.keys(dataPathTypes)) {
			out.set(path, dataPathTypes[path]);
		}
		for (const attribute of content.attributes || []) {
			if (!attribute.name) {
				continue;
			}
			out.set(attribute.name, (attribute.type || {}).types || []);
			for (const column of attribute.columns || []) {
				if (column.name) {
					out.set(attribute.name + '.' + column.name, (column.type || {}).types || []);
				}
			}
		}
		return out;
	}

	let dataTypes = new Map();

	function typeLabel(type) {
		return TYPE_LABELS[type] || type || 'Элемент';
	}

	/** Значение свойства с учётом записанного в properties и умолчания вида элемента. */
	function effective(item, property, value) {
		if (value !== undefined && value !== null && value !== '') {
			return value;
		}
		const fromProps = written(item, property);
		if (fromProps !== undefined && fromProps !== null && fromProps !== '') {
			return fromProps;
		}
		const defaults = layoutDefaults[item.type];
		return defaults ? defaults[property] : undefined;
	}

	/** Свойство, записанное в файле: у него нет отдельного поля в модели формы. */
	function written(item, property) {
		return item.properties ? item.properties[property] : undefined;
	}

	/** Свойство самой формы: оно записано в корне файла, а не у элемента, и умолчание у него своё. */
	function formProperty(property) {
		const value = content.properties ? content.properties[property] : undefined;
		if (value !== undefined && value !== null && value !== '') {
			return value;
		}
		const defaults = layoutDefaults.Form;
		return defaults ? defaults[property] : undefined;
	}

	/**
	 * Где стоит автоматическая командная панель формы.
	 *
	 * Положение задано свойством самой формы, а не панели. «Авто» платформа рисует сверху, «нет»
	 * панели не показывает совсем. Обычной командной панели это не касается: она стоит там, где
	 * записана в составе формы.
	 */
	function formCommandBarPlace() {
		const value = formProperty('CommandBarLocation');
		if (value === 'None') {
			return '';
		}
		return value === 'Bottom' ? 'bottom' : 'top';
	}

	function visibleNodes(nodes) {
		return nodes.filter((node) => !SERVICE_TYPES.has(node.item.type));
	}

	function findNode(nodes, key) {
		for (const node of nodes) {
			if (node.key === key) {
				return node;
			}
			const found = findNode(node.children, key);
			if (found) {
				return found;
			}
		}
		return null;
	}

	function findNodeWithSiblings(nodes, key) {
		for (let i = 0; i < nodes.length; i += 1) {
			const node = nodes[i];
			if (node.key === key) {
				return { node: node, siblings: nodes, index: i };
			}
			const nested = findNodeWithSiblings(node.children, key);
			if (nested) {
				return nested;
			}
		}
		return null;
	}

	function findNodeByItemName(nodes, itemName) {
		for (const node of nodes) {
			if (node.item && node.item.name === itemName) {
				return node;
			}
			const nested = findNodeByItemName(node.children, itemName);
			if (nested) {
				return nested;
			}
		}
		return null;
	}

	/** Узлы от корня до элемента: ключ собран из положения элемента в дереве. */
	function nodeChain(key) {
		const chain = [];
		let nodes = tree;
		let current = '';
		for (const part of String(key || '').split('/').slice(1)) {
			current += '/' + part;
			const node = nodes.find((candidate) => candidate.key === current);
			if (!node) {
				return chain;
			}
			chain.push(node);
			nodes = node.children;
		}
		return chain;
	}

	function element(tag, className, text) {
		const el = document.createElement(tag);
		if (className) {
			el.className = className;
		}
		if (text !== undefined && text !== null && text !== '') {
			el.textContent = String(text);
		}
		return el;
	}

	function select(key) {
		lastSelectionScope = 'items';
		state.selected = key;
		if (key === '__form__') {
			renderTree();
			renderPreview();
			renderBreadcrumbs();
			vscode.postMessage({ type: 'selectFormRoot' });
			return;
		}
		revealPage(key);
		renderTree();
		renderPreview();
		renderBreadcrumbs();
		const node = findNode(tree, key);
		vscode.postMessage({ type: 'select', item: node ? itemProperties(node.item) : undefined });
	}

	function renderBreadcrumbs() {
		const host = document.getElementById('formBreadcrumbs');
		if (!host) { return; }
		host.textContent = '';
		const formBtn = element('button', 'agy-crumb-btn' + (!state.selected || state.selected === '__form__' ? ' is-current' : ''), 'Форма');
		formBtn.type = 'button';
		formBtn.addEventListener('click', () => select('__form__'));
		host.append(formBtn);
		if (!state.selected || state.selected === '__form__') {
			return;
		}
		const chain = nodeChain(state.selected);
		for (let i = 0; i < chain.length; i += 1) {
			const node = chain[i];
			const sep = element('span', 'agy-crumb-sep', '›');
			host.append(sep);
			const label = (node.item && (node.item.name || typeLabel(node.item.type))) || '?';
			const isLast = i === chain.length - 1;
			const btn = element('button', 'agy-crumb-btn' + (isLast ? ' is-current' : ''), label);
			btn.type = 'button';
			btn.title = node.item && node.item.type ? typeLabel(node.item.type) : '';
			btn.addEventListener('click', () => select(node.key));
			host.append(btn);
		}
	}

	/** Выделенный элемент должен быть виден: закладки по пути к нему открываются на его странице. */
	function revealPage(key) {
		const chain = nodeChain(key);
		for (let i = 0; i + 1 < chain.length; i += 1) {
			if (chain[i].item.type === 'Pages' && chain[i + 1].item.type === 'Page') {
				state.activePage.set(chain[i].key, chain[i + 1].key);
			}
		}
	}

	/** Свойства самого элемента, без вложенных: панель «Свойства» рисует только его. */
	function itemProperties(item) {
		const own = Object.assign({}, item);
		delete own.items;
		return own;
	}

	const SVG_NS = 'http://www.w3.org/2000/svg';

	function createPathSvg(viewBox, pathD) {
		const svg = document.createElementNS(SVG_NS, 'svg');
		svg.setAttribute('viewBox', viewBox);
		svg.setAttribute('aria-hidden', 'true');
		const p = document.createElementNS(SVG_NS, 'path');
		p.setAttribute('d', pathD);
		svg.appendChild(p);
		return svg;
	}

	/** Значки элементов: рисуем сами, цвет наследуется от темы. */
	const ICON_SHAPES = {
		group: 'M4 10h14l4 4h22v24H4z',
		field: 'M4 16h40v16H4zm3 3v10h34V19z',
		label: 'M6 14h36v4H6zm0 10h26v4H6zm0 10h32v4H6z',
		button: 'M4 16h40v16H4zm4 4v8h32v-8z',
		table: 'M4 10h40v28H4zm4 4v6h12v-6zm16 0v6h16v-6zM8 24v10h12V24zm16 0v10h16V24z',
		bar: 'M4 14h40v8H4zm0 14h24v6H4z',
		page: 'M10 6h18l10 10v26H10zm16 3v9h9z',
		checkbox: 'M8 8h32v32H8zm5 5v22h22V13zm4 11 4-4 4 4 7-7 4 4-11 11z',
		radio: 'M24 8a16 16 0 1 0 0 32 16 16 0 0 0 0-32zm0 4a12 12 0 1 1 0 24 12 12 0 0 1 0-24zm0 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14z',
		search: 'M20 6a14 14 0 1 0 8.5 25.1l9.7 9.7 3-3-9.7-9.7A14 14 0 0 0 20 6zm0 4a10 10 0 1 1 0 20 10 10 0 0 1 0-20z',
		tooltip: 'M6 8h36v24H24l-8 8v-8H6z',
		type: 'M6 12h36v6H6zm6 12h24v6H12zm6 12h12v6H18z',
		calendar: 'M12 4h5v5h14V4h5v5h6v35H6V9h6zm-2 14v22h28V18z',
	};

	const ICON_BY_TYPE = {
		UsualGroup: 'group',
		ColumnGroup: 'group',
		ButtonGroup: 'bar',
		Popup: 'bar',
		CommandBar: 'bar',
		AutoCommandBar: 'bar',
		ContextMenu: 'bar',
		Pages: 'page',
		Page: 'page',
		Button: 'button',
		Table: 'table',
		LabelDecoration: 'label',
		LabelField: 'label',
		PictureDecoration: 'label',
		CheckBoxField: 'checkbox',
		RadioButtonField: 'radio',
		SearchStringAddition: 'search',
		SearchControlAddition: 'search',
		ViewStatusAddition: 'search',
		ExtendedTooltip: 'tooltip',
	};

	function icon(shapeKey) {
		const box = element('span', 'item-icon');
		const shape = ICON_SHAPES[shapeKey] || ICON_SHAPES.field;
		box.replaceChildren(createPathSvg('0 0 48 48', shape));
		return box;
	}

	function itemIcon(type) {
		return icon(ICON_BY_TYPE[type] || 'field');
	}

	/** SVG-значки стандартных команд 1С для кнопок командной панели и формы (16x16). */
	const COMMAND_ICON_SHAPES = {
		Add: 'M7.25 2.5h1.5v4.75H13.5v1.5H8.75V13.5h-1.5V8.75H2.5v-1.5h4.75V2.5z',
		Create: 'M7.25 2.5h1.5v4.75H13.5v1.5H8.75V13.5h-1.5V8.75H2.5v-1.5h4.75V2.5z',
		Copy: 'M3.5 2h7v2H5v7H3.5V2zm3 3h6.5v9H6.5V5zm1.5 1.5v6h3.5v-6H8z',
		Change: 'M11.8 2.2l2 2-7.8 7.8H4v-2l7.8-7.8zm-6.3 8.3v.5h.5l6.1-6.1-.5-.5-6.1 6.1z',
		Delete: 'M4.2 3.2L8 7l3.8-3.8 1 1L9 8l3.8 3.8-1 1L8 9l-3.8 3.8-1-1L7 8 3.2 4.2l1-1z',
		SetDeletionMark: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zm0 1.4a4.6 4.6 0 0 1 2.9 1.04L4.44 10.9A4.6 4.6 0 0 1 8 3.4zm0 9.2a4.6 4.6 0 0 1-2.9-1.04l6.46-6.46A4.6 4.6 0 0 1 8 12.6z',
		MoveUp: 'M8 3l4.5 4.5-1.1 1.1L8.75 5.95V13h-1.5V5.95L4.6 8.6 3.5 7.5 8 3z',
		MoveDown: 'M7.25 3h1.5v7.05l2.65-2.65 1.1 1.1L8 13 3.5 8.5l1.1-1.1 2.65 2.65V3z',
		Refresh: 'M12.5 4.5A5.5 5.5 0 1 0 13.3 9.5h-1.6a4 4 0 1 1-.8-4.1L9 7.3h4.5V2.8l-1 1.7z',
		Find: 'M6.8 2.5a4.3 4.3 0 1 0 2.6 7.7l3.2 3.2 1.1-1.1-3.2-3.2a4.3 4.3 0 0 0-3.7-6.6zm0 1.5a2.8 2.8 0 1 1 0 5.6 2.8 2.8 0 0 1 0-5.6z',
		CancelSearch: 'M2.5 3.5h9l-3.4 4.2v4.3l-2.2-1.2V7.7L2.5 3.5zm8 6.5l1 1-1.3 1.3 1.3 1.3-1 1-1.3-1.3-1.3 1.3-1-1 1.3-1.3-1.3-1.3 1-1 1.3 1.3 1.3-1.3z',
		Print: 'M4.5 2h7v3h2v6h-2v3h-7v-3h-2V5h2V2zm1.5 1.5V5h4V3.5H6zm0 6.5v2.5h4V10H6zm-2-3.5v3h.5V8.5h7V9.5h.5v-3H4z',
		Help: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zm0 1.4a4.6 4.6 0 1 1 0 9.2 4.6 4.6 0 0 1 0-9.2zm-.1 1.8c-1.1 0-1.9.6-2 1.6h1.3c.1-.4.3-.6.7-.6.4 0 .7.2.7.6 0 .3-.2.5-.6.8-.6.4-.9.8-.9 1.5v.3h1.3v-.2c0-.4.2-.7.6-1 .6-.4 1-.9 1-1.6 0-.9-.8-1.4-2.1-1.4zm-.7 5.5v1.3h1.4v-1.3H7.2z',
		CustomizeForm: 'M3 4.5h10v1.4H3V4.5zm2 3h8v1.4H5V7.5zm-2 3h10v1.4H3v-1.4z',
		Write: 'M3 2h8.5L14 4.5V14H3V2zm1.5 1.5v9h8V5.1l-1.6-1.6H10v3H5.5v-3h-1zm2 0v1.8h2.2V3.5H6.5zm-.5 5h4v3H6v-3z',
		WriteAndClose: 'M3 2h8.5L14 4.5V14H3V2zm1.5 1.5v9h8V5.1l-1.6-1.6H4.5zm2.2 5.2l1.3 1.3 2.8-2.8 1 1-3.8 3.8-2.3-2.3 1-1z',
		Post: 'M3 2h7l3 3v9H3V2zm1.5 1.5v9h7V5.6L9.4 3.5H4.5zm1.3 5l1.4 1.4 2.8-2.8 1 1-3.8 3.8-2.4-2.4 1-1z',
		PostAndClose: 'M6.4 10.6L3.5 7.7 2.4 8.8l4 4 7.2-7.2-1.1-1.1-6.1 6.1z',
		OutputList: 'M3 3.5h2v1.5H3V3.5zm3.5 0H13V5H6.5V3.5zM3 7.25h2v1.5H3v-1.5zm3.5 0H13v1.5H6.5v-1.5zM3 11h2v1.5H3V11zm3.5 0H13v1.5H6.5V11z',
		FindByCurrentValue: 'M2.5 3h11l-4.2 5v4.5l-2.6-1.3V8L2.5 3z',
		SortListAsc: 'M4 3v8.1L2.4 9.5l-1 1 3.3 3.3 3.3-3.3-1-1L5.5 11.1V3H4zm5 1h5v1.5H9V4zm0 3.5h4V9H9V7.5zM9 11h3v1.5H9V11z',
		SortListDesc: 'M4 13V4.9L2.4 6.5l-1-1L4.7 2.2 8 5.5l-1 1L5.5 4.9V13H4zm5-9h3v1.5H9V4zm0 3.5h4V9H9V7.5zM9 11h5v1.5H9V11z',
	};

	const DEFAULT_COMMAND_ICON_SHAPE = 'M6 3.5L10.5 8 6 12.5 4.8 11.3 8.1 8 4.8 4.7 6 3.5z';

	function extractStandardCommandName(commandName) {
		const raw = String(commandName || '');
		const marker = 'StandardCommand.';
		const idx = raw.lastIndexOf(marker);
		return idx >= 0 ? raw.slice(idx + marker.length) : '';
	}

	function commandIcon(commandName) {
		const box = element('span', 'pv-btn-icon');
		const shape = (commandName && COMMAND_ICON_SHAPES[commandName]) || DEFAULT_COMMAND_ICON_SHAPE;
		box.replaceChildren(createPathSvg('0 0 16 16', shape));
		return box;
	}

	// Дерево элементов

	function syncElementsToolbar() {
		const toolbar = document.getElementById('elementsToolbar');
		if (!toolbar) {
			return;
		}
		toolbar.classList.toggle('hidden', !canEditAttributes);
		if (!canEditAttributes) {
			return;
		}
		const upBtn = document.getElementById('moveItemUpBtn');
		const downBtn = document.getElementById('moveItemDownBtn');
		const delBtn = document.getElementById('delFormItemBtn');
		const loc = state.selected && state.selected !== '__form__' ? findNodeWithSiblings(tree, state.selected) : null;
		const visibleSiblings = loc ? visibleNodes(loc.siblings) : [];
		const visibleIdx = loc ? visibleSiblings.indexOf(loc.node) : -1;
		if (upBtn) {
			upBtn.disabled = !(loc && loc.node.item && loc.node.item.name && visibleIdx > 0);
		}
		if (downBtn) {
			downBtn.disabled = !(loc && loc.node.item && loc.node.item.name && visibleIdx >= 0 && visibleIdx + 1 < visibleSiblings.length);
		}
		if (delBtn) {
			delBtn.disabled = !(loc && loc.node.item && loc.node.item.name);
		}
	}

	function clearDropIndicators(host) {
		for (const el of host.querySelectorAll('.is-drop-before, .is-drop-after, .is-drop-into, .pv-drop-before, .pv-drop-after, .pv-drop-into')) {
			el.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-into', 'pv-drop-before', 'pv-drop-after', 'pv-drop-into');
		}
	}

	function parentContextOfNode(node) {
		if (!node || !node.key) {
			return { parentNode: null, containerType: 'Form' };
		}
		const lastSlash = node.key.lastIndexOf('/');
		const parentKey = lastSlash > 0 ? node.key.slice(0, lastSlash) : '';
		const parentNode = parentKey ? findNode(tree, parentKey) : null;
		return {
			parentNode: parentNode,
			containerType: parentNode && parentNode.item ? (parentNode.item.type || 'Form') : 'Form',
		};
	}

	const AUX_ITEM_TYPES = new Set([
		'AutoCommandBar',
		'ContextMenu',
		'ExtendedTooltip',
		'SearchStringAddition',
		'ViewStatusAddition',
		'SearchControlAddition',
	]);

	function isAuxNode(node) {
		return Boolean(node && node.item && AUX_ITEM_TYPES.has(node.item.type));
	}

	function buildButtonContainerArgs(containerNode) {
		if (!containerNode || !containerNode.item) {
			return {};
		}
		if (containerNode.item.type === 'AutoCommandBar') {
			const ctx = parentContextOfNode(containerNode);
			if (ctx.parentNode && ctx.parentNode.item && ctx.parentNode.item.type === 'Table' && ctx.parentNode.item.name) {
				return { ownerItemName: ctx.parentNode.item.name, targetAuxTag: 'autoCommandBar' };
			}
			return { targetAuxTag: 'autoCommandBar' };
		}
		if (containerNode.item.type === 'ContextMenu') {
			const ctx = parentContextOfNode(containerNode);
			if (ctx.parentNode && ctx.parentNode.item && ctx.parentNode.item.name) {
				return { ownerItemName: ctx.parentNode.item.name, targetAuxTag: 'contextMenu' };
			}
			return { targetAuxTag: 'contextMenu' };
		}
		return containerNode.item.name ? { targetContainerName: containerNode.item.name } : {};
	}

	function canAcceptDraggedPayload(targetContainerType, draggingItemType) {
		if (draggingCommand) {
			return canAcceptChildItemType(targetContainerType, 'Button');
		}
		if (draggingDataAttr) {
			const attrKind = draggingDataAttr.isTabular ? 'Table' : 'Field';
			return canAcceptChildItemType(targetContainerType, attrKind);
		}
		if (draggingItemName) {
			if (!draggingItemType) { return true; }
			return canAcceptChildItemType(targetContainerType, draggingItemType);
		}
		return false;
	}

	function findDraggingItemType() {
		if (!draggingItemName) { return ''; }
		const found = findNodeByItemName(tree, draggingItemName);
		return found && found.item ? (found.item.type || '') : '';
	}

	function executeDropOnTarget(targetNode, mode) {
		if (draggingCommand) {
			const cmd = draggingCommand;
			draggingCommand = null;
			const payload = {
				type: 'addButtonForCommand',
				commandName: cmd.commandName,
				title: cmd.title,
				dataPath: cmd.dataPath || undefined,
			};
			if (!targetNode) {
				vscode.postMessage(payload);
				return;
			}
			if (mode === 'into') {
				Object.assign(payload, buildButtonContainerArgs(targetNode));
				vscode.postMessage(payload);
				return;
			}
			if (mode === 'before') {
				const loc = findNodeWithSiblings(tree, targetNode.key);
				const vis = loc ? visibleNodes(loc.siblings) : [];
				const vIdx = loc ? vis.indexOf(loc.node) : -1;
				if (vIdx > 0 && vis[vIdx - 1].item && vis[vIdx - 1].item.name) {
					payload.afterItemName = vis[vIdx - 1].item.name;
				} else {
					const ctx = parentContextOfNode(targetNode);
					Object.assign(payload, buildButtonContainerArgs(ctx.parentNode), { index: 0 });
				}
				vscode.postMessage(payload);
				return;
			}
			if (targetNode.item && targetNode.item.name) {
				payload.afterItemName = targetNode.item.name;
			}
			vscode.postMessage(payload);
			return;
		}
		if (draggingDataAttr) {
			const dropped = draggingDataAttr;
			draggingDataAttr = null;
			const payload = {
				type: 'dropAttributeToFormItems',
				attrName: dropped.attrName,
				dataPath: dropped.dataPath,
				attrTypes: dropped.attrTypes || [],
			};
			if (targetNode && mode === 'into' && CONTAINER_ITEM_TYPES.has(targetNode.item.type) && targetNode.item.name) {
				payload.parentName = targetNode.item.name;
			} else if (targetNode && targetNode.item && targetNode.item.name) {
				payload.afterItemName = targetNode.item.name;
			}
			vscode.postMessage(payload);
			return;
		}
		if (draggingItemName) {
			const moving = draggingItemName;
			draggingItemName = null;
			draggingNodeKey = null;
			if (!targetNode) {
				vscode.postMessage({ type: 'reparentFormItem', itemName: moving, target: {} });
				return;
			}
			const target = mode === 'into'
				? { targetParentName: targetNode.item.name }
				: mode === 'before'
					? { beforeItemName: targetNode.item.name }
					: { afterItemName: targetNode.item.name };
			vscode.postMessage({ type: 'reparentFormItem', itemName: moving, target: target });
		}
	}

	function nodeMatchesSearch(node, q) {
		if (!q) { return false; }
		const item = node.item || {};
		const text = [item.name || '', item.title || '', item.dataPath || '', typeLabel(item.type)].join(' ').toLowerCase();
		return text.includes(q);
	}

	function subtreeMatchesSearch(node, q) {
		if (!q) { return true; }
		if (nodeMatchesSearch(node, q)) { return true; }
		return visibleNodes(node.children || []).some((ch) => subtreeMatchesSearch(ch, q));
	}

	function cfeStateBadgeInfo(cfeState) {
		if (cfeState === 'base-unadopted') { return { text: '[Б]', cls: 'cfe-badge-base', title: 'Элемент базовой формы (не заимствован)' }; }
		if (cfeState === 'adopted-unchanged') { return { text: '[З]', cls: 'cfe-badge-adopted', title: 'Заимствован из базовой формы без изменений' }; }
		if (cfeState === 'adopted-modified') { return { text: '[З*]', cls: 'cfe-badge-modified', title: 'Заимствован и изменён в расширении' }; }
		if (cfeState === 'extension-own') { return { text: '[+]', cls: 'cfe-badge-own', title: 'Собственный элемент расширения' }; }
		return null;
	}

	function appendCfeBadge(container, cfeState) {
		if (!content.isExtensionForm || !cfeState) {
			return;
		}
		const info = cfeStateBadgeInfo(cfeState);
		if (!info) { return; }
		const badge = element('span', 'cfe-badge ' + info.cls, info.text);
		badge.title = info.title;
		container.append(badge);
	}

	function cfeMatchesFilter(cfeState) {
		if (!content.isExtensionForm) { return true; }
		if (!state.cfeShowBaseItems && cfeState === 'base-unadopted') { return false; }
		if (state.cfeFilterModifiedOnly && cfeState !== 'adopted-modified' && cfeState !== 'extension-own') {
			return false;
		}
		return true;
	}

	function syncCfeBanner() {
		const banner = document.getElementById('cfeBanner');
		const titleEl = document.getElementById('cfeBannerTitle');
		const countersEl = document.getElementById('cfeBannerCounters');
		const baseBtn = document.getElementById('cfeOpenBaseFormBtn');
		if (!banner) { return; }
		if (!content.isExtensionForm) {
			banner.classList.add('hidden');
			return;
		}
		banner.classList.remove('hidden');
		const extMeta = (content.extensionInfo && content.extensionInfo.extensionInfo) || {};
		const nameParts = [extMeta.name || 'Расширение CFE'];
		if (extMeta.purpose) { nameParts.push('(' + extMeta.purpose + ')'); }
		if (titleEl) { titleEl.textContent = nameParts.join(' '); }
		const counters = (content.cfeDiff && content.cfeDiff.counters) || { adopted: 0, modified: 0, own: 0 };
		if (countersEl) {
			countersEl.textContent = `Заимств: ${counters.adopted || 0} | Изм: ${counters.modified || 0} | Своих: ${counters.own || 0}`;
		}
		if (baseBtn) {
			baseBtn.disabled = !(content.extensionInfo && content.extensionInfo.baseFormPath);
		}
	}

	function renderTree() {
		syncElementsToolbar();
		const host = document.getElementById('elementsTree');
		host.textContent = '';
		const nodes = visibleNodes(tree);
		const q = (formSearchQuery || '').trim().toLowerCase();
		const formRow = element('div', 'tree-row' + (state.selected === '__form__' ? ' is-selected' : ''));
		formRow.style.paddingLeft = '4px';
		const formTwisty = element('span', 'tree-twisty', nodes.length > 0 ? (state.collapsed.has('__form__') && !q ? '▸' : '▾') : '');
		if (nodes.length > 0) {
			formTwisty.addEventListener('click', (event) => {
				event.stopPropagation();
				if (state.collapsed.has('__form__')) {
					state.collapsed.delete('__form__');
				} else {
					state.collapsed.add('__form__');
				}
				renderTree();
			});
		}
		formRow.append(formTwisty);
		formRow.append(icon('page'));
		formRow.append(element('span', 'tree-name', 'Форма'));
		formRow.append(element('span', 'tree-type', 'Управляемая форма'));
		formRow.addEventListener('click', () => select('__form__'));
		if (canEditAttributes) {
			formRow.addEventListener('dragover', (event) => {
				if (!canAcceptDraggedPayload('Form', findDraggingItemType())) { return; }
				event.preventDefault();
				clearDropIndicators(host);
				formRow.classList.add('is-drop-into');
			});
			formRow.addEventListener('drop', (event) => {
				if (!canAcceptDraggedPayload('Form', findDraggingItemType())) { return; }
				event.preventDefault();
				clearDropIndicators(host);
				executeDropOnTarget(null, 'into');
			});
		}
		host.append(formRow);
		if (nodes.length === 0) {
			host.append(element('div', 'empty-note', 'Элементов нет'));
		} else {
			const childrenWrap = treeLevel(nodes, 1, host, q);
			childrenWrap.className = 'tree-children' + (state.collapsed.has('__form__') && !q ? ' is-collapsed' : '');
			host.append(childrenWrap);
		}
		if (content.isExtensionForm && state.cfeShowBaseItems && !state.cfeFilterModifiedOnly && content.cfeDiff && Array.isArray(content.cfeDiff.baseOnlyItems)) {
			const baseItems = content.cfeDiff.baseOnlyItems.filter((bi) =>
				!q || (bi.name + ' ' + (bi.title || '') + ' ' + (bi.itemType || '')).toLowerCase().includes(q)
			);
			for (const bi of baseItems) {
				const bRow = element('div', 'tree-row is-cfe-base-unadopted');
				bRow.style.paddingLeft = '16px';
				bRow.append(element('span', 'tree-twisty', ''));
				bRow.append(itemIcon(bi.itemType || 'InputField'));
				bRow.append(element('span', 'tree-name', bi.name));
				appendCfeBadge(bRow, 'base-unadopted');
				if (canEditAttributes) {
					const act = element('span', 'cfe-inline-actions');
					const btn = element('button', 'cfe-action-btn', 'Заимствовать');
					btn.type = 'button';
					btn.addEventListener('click', (ev) => {
						ev.stopPropagation();
						vscode.postMessage({ type: 'cfeBorrowEntity', entityKind: 'item', name: bi.name });
					});
					act.append(btn);
					bRow.append(act);
				}
				host.append(bRow);
			}
		}
	}

	function treeLevel(nodes, depth, host, q) {
		const box = document.createElement('div');
		for (const node of nodes) {
			if (q && !subtreeMatchesSearch(node, q)) {
				continue;
			}
			const children = visibleNodes(node.children);
			const nodeMatchesCfe = !content.isExtensionForm || cfeMatchesFilter(node.item.cfeState);
			const hasMatchingChild = children.some((ch) => !content.isExtensionForm || cfeMatchesFilter(ch.item.cfeState));
			if (!nodeMatchesCfe && !hasMatchingChild) {
				continue;
			}
			const isMatch = q && nodeMatchesSearch(node, q);
			const isCollapsed = !q && state.collapsed.has(node.key);
			const row = element(
				'div',
				'tree-row' + (state.selected === node.key ? ' is-selected' : '') + (isMatch ? ' is-search-match' : '')
			);
			row.style.paddingLeft = 4 + depth * 12 + 'px';
			const twisty = element('span', 'tree-twisty', children.length > 0 ? (isCollapsed ? '▸' : '▾') : '');
			if (children.length > 0) {
				twisty.addEventListener('click', (event) => {
					event.stopPropagation();
					if (state.collapsed.has(node.key)) {
						state.collapsed.delete(node.key);
					} else {
						state.collapsed.add(node.key);
					}
					renderTree();
				});
			}
			row.append(twisty);
			row.append(itemIcon(node.item.type));
			row.append(element('span', 'tree-name', node.item.name || typeLabel(node.item.type)));
			row.append(element('span', 'tree-type', typeLabel(node.item.type)));
			appendCfeBadge(row, node.item.cfeState);
			if (canEditAttributes && content.isExtensionForm && node.item.name && !isAuxNode(node)) {
				if (node.item.cfeState === 'adopted-modified') {
					const act = element('span', 'cfe-inline-actions');
					const rstBtn = element('button', 'cfe-action-btn', 'Сбросить');
					rstBtn.type = 'button';
					rstBtn.title = 'Сбросить к эталону базовой формы';
					rstBtn.addEventListener('click', (ev) => {
						ev.stopPropagation();
						vscode.postMessage({ type: 'cfeResetEntity', entityKind: 'item', name: node.item.name });
					});
					act.append(rstBtn);
					row.append(act);
				}
			}
			row.addEventListener('click', () => select(node.key));
			row.addEventListener('contextmenu', (event) => showContextMenu(event, node));
			if (canEditAttributes && node.item && (node.item.name || node.item.type === 'AutoCommandBar')) {
				if (node.item.name && !isAuxNode(node)) {
					row.draggable = true;
					row.addEventListener('dragstart', (event) => {
						draggingItemName = node.item.name;
						draggingNodeKey = node.key;
						row.classList.add('is-dragging');
						if (event.dataTransfer) {
							event.dataTransfer.effectAllowed = 'move';
							event.dataTransfer.setData('text/plain', node.item.name);
						}
					});
					row.addEventListener('dragend', () => {
						draggingItemName = null;
						draggingNodeKey = null;
						row.classList.remove('is-dragging');
						if (host) { clearDropIndicators(host); }
					});
				}
				row.addEventListener('dragover', (event) => {
					if (!draggingItemName && !draggingDataAttr && !draggingCommand) { return; }
					if (draggingItemName && draggingItemName === node.item.name) { return; }
					if (draggingNodeKey && node.key.startsWith(draggingNodeKey + '/')) { return; }
					const rect = row.getBoundingClientRect();
					const relY = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
					const isContainer = CONTAINER_ITEM_TYPES.has(node.item.type);
					let mode = 'after';
					if (isContainer) {
						mode = relY < 0.25 ? 'before' : relY > 0.75 ? 'after' : 'into';
					} else {
						mode = relY < 0.5 ? 'before' : 'after';
					}
					const targetContainerType = mode === 'into'
						? (node.item.type || 'Form')
						: parentContextOfNode(node).containerType;
					if (!canAcceptDraggedPayload(targetContainerType, findDraggingItemType())) {
						return;
					}
					event.preventDefault();
					if (host) { clearDropIndicators(host); }
					row.classList.add('is-drop-' + mode);
					row.dataset.dropMode = mode;
				});
				row.addEventListener('dragleave', () => {
					row.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-into');
				});
				row.addEventListener('drop', (event) => {
					if (!draggingItemName && !draggingDataAttr && !draggingCommand) { return; }
					if (draggingItemName && draggingItemName === node.item.name) { return; }
					if (draggingNodeKey && node.key.startsWith(draggingNodeKey + '/')) { return; }
					const mode = row.dataset.dropMode || 'after';
					const targetContainerType = mode === 'into'
						? (node.item.type || 'Form')
						: parentContextOfNode(node).containerType;
					if (!canAcceptDraggedPayload(targetContainerType, findDraggingItemType())) {
						return;
					}
					event.preventDefault();
					if (host) { clearDropIndicators(host); }
					executeDropOnTarget(node, mode);
				});
			}
			box.append(row);
			if (children.length > 0) {
				const childBox = treeLevel(children, depth + 1, host, q);
				childBox.className = 'tree-children' + (isCollapsed ? ' is-collapsed' : '');
				box.append(childBox);
			}
		}
		return box;
	}

	// Превью

	function syncPreviewViewportLayout(host) {
		if (!host) {
			return;
		}
		const outer = host.querySelector('.pv-viewport-outer');
		const frame = host.querySelector('.pv-viewport-frame');
		if (!outer || !frame) {
			foldTightGroups(host);
			alignGroupTitles(host);
			alignLabelColumns(host);
			return;
		}
		const preset = PREVIEW_VIEWPORTS[previewViewport] || null;
		const scale = previewScale || 1;
		const isScaled = Math.abs(scale - 1) > 0.001;

		frame.style.transform = '';
		frame.classList.remove('is-scaled');
		outer.style.width = '';
		outer.style.height = '';

		if (preset) {
			frame.classList.remove('is-auto');
			frame.classList.add('is-fixed-viewport');
			frame.style.width = preset.width + 'px';
			frame.style.minHeight = preset.height + 'px';
		} else {
			frame.classList.add('is-auto');
			frame.classList.remove('is-fixed-viewport');
			frame.style.minHeight = '';
			if (isScaled) {
				const availWidth = Math.max(320, host.clientWidth - 24);
				frame.style.width = availWidth + 'px';
			} else {
				frame.style.width = '';
			}
		}

		foldTightGroups(frame);
		alignGroupTitles(frame);
		alignLabelColumns(frame);

		if (isScaled) {
			const unscaledWidth = Math.max(1, Math.ceil(frame.offsetWidth));
			const unscaledHeight = Math.max(1, Math.ceil(frame.offsetHeight));
			frame.classList.add('is-scaled');
			frame.style.transform = 'scale(' + scale + ')';
			outer.style.width = Math.ceil(unscaledWidth * scale) + 'px';
			outer.style.height = Math.ceil(unscaledHeight * scale) + 'px';
		}
	}

	function previewNavigationPanel() {
		const ci = content.commandInterface;
		if (!ci || !Array.isArray(ci.navigationGroups)) {
			return null;
		}
		const visibleGroups = ci.navigationGroups
			.map((g) => ({
				...g,
				items: (g.items || []).filter((it) => it.userVisibleCommon !== false),
			}))
			.filter((g) => g.items.length > 0);
		if (visibleGroups.length === 0) {
			return null;
		}
		const strip = element('div', 'pv-nav-panel');
		for (const grp of visibleGroups) {
			const gBox = element('div', 'pv-nav-group');
			gBox.append(element('span', 'pv-nav-group-label', (grp.title || grp.id) + ':'));
			for (const cmdItem of grp.items) {
				const link = element('button', 'pv-nav-link' + (state.selectedCmi === cmdItem.id ? ' is-selected' : ''), cmdItem.presentation || cmdItem.command);
				link.type = 'button';
				link.title = cmdItem.command;
				link.addEventListener('click', (ev) => {
					ev.stopPropagation();
					state.selectedCmi = cmdItem.id;
					switchLeftTab('cmdInterface');
					renderCommandInterface();
					renderPreview();
				});
				gBox.append(link);
			}
			strip.append(gBox);
		}
		return strip;
	}

	function collectSubTreeFieldNames(item, outSet) {
		if (!item) { return; }
		if (item.name) { outSet.add(item.name); }
		const dp = item.dataPath || (item.properties && item.properties.DataPath);
		if (dp) { outSet.add(dp); }
		for (const ch of item.items || []) {
			collectSubTreeFieldNames(ch, outSet);
		}
	}

	function matchingConditionalAppearanceRules(item) {
		if (!item) {
			return [];
		}
		const out = [];
		const itemName = item.name || '';
		const dp = item.dataPath || (item.properties && item.properties.DataPath) || '';
		const doc = content.conditionalAppearance;
		if (doc && Array.isArray(doc.items)) {
			for (let i = 0; i < doc.items.length; i += 1) {
				const rule = doc.items[i];
				if (!rule || rule.use === false) { continue; }
				const sel = rule.selection || [];
				const matched = sel.some((s) => {
					if (!s || s.use === false || !s.field) { return false; }
					return s.field === itemName || (dp && (s.field === dp || dp.endsWith('.' + s.field)));
				});
				if (matched) {
					out.push({ rule, index: i, source: 'form' });
				}
			}
		}
		if (item.type === 'Table' && dp && content.dynamicListSettings && content.dynamicListSettings[dp]) {
			const dlCa = content.dynamicListSettings[dp].conditionalAppearance;
			if (dlCa && Array.isArray(dlCa.items)) {
				const tableFields = new Set();
				collectSubTreeFieldNames(item, tableFields);
				for (let i = 0; i < dlCa.items.length; i += 1) {
					const rule = dlCa.items[i];
					if (!rule || rule.use === false) { continue; }
					const sel = rule.selection || [];
					const matched = sel.length === 0 || sel.some((s) => {
						if (!s || s.use === false || !s.field) { return false; }
						return tableFields.has(s.field);
					});
					if (matched) {
						out.push({ rule, index: i, source: 'list' });
					}
				}
			}
		}
		return out;
	}

	function applyConditionalAppearancePreview(box, item) {
		const matches = matchingConditionalAppearanceRules(item);
		if (matches.length === 0) {
			return;
		}
		const firstFormMatch = matches.find((m) => m.source === 'form') || matches[0];
		const tipLines = [];
		for (const entry of matches) {
			const ruleName = readDcsLocalText(entry.rule.presentation) || ('Правило #' + (entry.index + 1));
			const appliedKeys = [];
			for (const param of entry.rule.appearance || []) {
				if (!param || param.use === false) { continue; }
				const key = param.canonicalKey || param.parameter || '';
				if (key) { appliedKeys.push(param.parameter || key); }
				const val = param.value && param.value.value !== undefined ? String(param.value.value) : '';
				if ((key === 'BackColor' || key === 'ЦветФона') && val) {
					const css = resolvePreviewCssColor(val);
					if (css) { box.style.backgroundColor = css; }
				} else if ((key === 'TextColor' || key === 'ЦветТекста') && val) {
					const css = resolvePreviewCssColor(val);
					if (css) { box.style.color = css; }
				} else if ((key === 'Visible' || key === 'Видимость') && val === 'false') {
					box.style.opacity = '0.45';
				} else if ((key === 'Enabled' || key === 'Доступность') && val === 'false') {
					box.style.opacity = '0.6';
				} else if ((key === 'Font' || key === 'Шрифт') && param.value) {
					if (param.value.bold) { box.style.fontWeight = '700'; }
					if (param.value.italic) { box.style.fontStyle = 'italic'; }
					const decor = [];
					if (param.value.underline) { decor.push('underline'); }
					if (param.value.strikeout) { decor.push('line-through'); }
					if (decor.length > 0) { box.style.textDecoration = decor.join(' '); }
					if (param.value.faceName) { box.style.fontFamily = param.value.faceName; }
					if (param.value.height) { box.style.fontSize = String(param.value.height) + 'pt'; }
				}
			}
			tipLines.push(appliedKeys.length > 0 ? `${ruleName}: ${appliedKeys.join(', ')}` : ruleName);
		}
		const badge = element('span', 'pv-ca-badge', matches.length > 1 ? `УО·${matches.length}` : 'УО');
		badge.title = 'Условное оформление:\n' + tipLines.join('\n');
		badge.addEventListener('click', (ev) => {
			ev.stopPropagation();
			vscode.postMessage({ type: 'openConditionalAppearanceModal', ruleIndex: firstFormMatch.index });
		});
		box.append(badge);
	}

	function renderPreview() {
		const host = document.getElementById('preview');
		host.textContent = '';
		const nodes = visibleNodes(tree);
		if (nodes.length === 0) {
			host.append(element('div', 'empty-note', 'Форма пуста'));
			return;
		}
		// Сама форма - такой же контейнер: у неё есть и группировка, и выравнивание дочерних элементов.
		const layout = groupLayout(formProperty('Group'));
		const root = element('div', 'pv-group ' + layout + alignClass(formProperty('ChildrenAlign')));
		markTitlesSide(root, formProperty('ChildrenAlign'));
		root.style.border = 'none';
		const place = formCommandBarPlace();
		const auto = (node) => node.item.type === 'AutoCommandBar';
		const bars = place === '' ? [] : nodes.filter(auto);
		formOwnBars.clear();
		formSourceBars.clear();
		tableBarKinds.clear();
		tableBarNames.clear();
		tablePlacedCommands.clear();
		barAdditions.clear();
		collectTableCommands(nodes);
		for (const bar of bars) {
			formOwnBars.add(bar.item);
		}
		collectCommandSources(nodes, bars.some((bar) => autoFilled(bar.item)));
		const body = nodes.filter((node) => !auto(node));
		assignBarAdditions(body, bars.map((bar) => bar.item));
		const boxes = body.map((node) => previewNode(node));
		if (layout.indexOf('is-horizontal') === 0) {
			stretchRow(body, boxes);
		} else {
			stretchColumn(body, boxes);
		}
		for (const box of boxes) {
			root.append(box);
		}
		// Содержимое формы занимает её целиком, поэтому свободная высота доходит до самого элемента.
		if (boxes.some((box) => box.classList.contains('is-stretched-down'))) {
			root.style.flex = '1 1 auto';
		}
		// Панель формы лежит над содержимым или под ним, а не внутри него, поэтому идёт соседом.
		const form = element('div', 'pv-form');
		const navPanel = previewNavigationPanel();
		if (navPanel) {
			form.append(navPanel);
		}
		for (const bar of place === 'top' ? bars : []) {
			form.append(previewNode(bar));
		}
		form.append(root);
		for (const bar of place === 'bottom' ? bars : []) {
			form.append(previewNode(bar));
		}
		const outer = element('div', 'pv-viewport-outer');
		const frame = element('div', 'pv-viewport-frame');
		frame.append(form);
		outer.append(frame);
		if (canEditAttributes) {
			form.addEventListener('dragover', (event) => {
				if (!canAcceptDraggedPayload('Form', findDraggingItemType())) { return; }
				event.preventDefault();
				clearDropIndicators(host);
				form.classList.add('pv-drop-into');
			});
			form.addEventListener('dragleave', (event) => {
				if (event.target === form) {
					form.classList.remove('pv-drop-into');
				}
			});
			form.addEventListener('drop', (event) => {
				if (!canAcceptDraggedPayload('Form', findDraggingItemType())) { return; }
				event.preventDefault();
				clearDropIndicators(host);
				executeDropOnTarget(null, 'into');
			});
		}
		host.append(outer);
		syncPreviewViewportLayout(host);
	}

	/**
	 * Раскладывает служебные части таблиц по обслуживающим их командным панелям.
	 *
	 * Строку поиска платформа рисует не отдельной строкой, а внутри той панели, которая обслуживает
	 * таблицу: собственной панели таблицы, а если та не показана - панели, которую платформа
	 * наполняет сама. На форме списка это записанная панель с источником команд, а не пустая
	 * автоматическая панель формы, и лежать она может выше самой таблицы, поэтому раскладка идёт
	 * до отрисовки.
	 */
	function assignBarAdditions(body, formBars) {
		const filled = formBars.filter((bar) => autoFilled(bar));
		const tables = [];
		const walk = (nodes, inTable) => {
			for (const node of visibleNodes(nodes)) {
				if (node.item.type === 'Table') {
					tables.push(node);
					walk(node.children, true);
					continue;
				}
				if (!inTable && isCommandBar(node.item.type) && autoFilled(node.item)) {
					filled.push(node.item);
				}
				walk(node.children, inTable);
			}
		};
		walk(body, false);
		for (const table of tables) {
			const location = effective(table.item, 'CommandBarLocation', written(table.item, 'CommandBarLocation'));
			const children = visibleNodes(table.children);
			const own = location === 'None' ? undefined : children.find((child) => isCommandBar(child.item.type));
			const serving = own ? own.item : filled[0];
			const additions = children.filter((child) => isBar(child.item.type)
				&& !isCommandBar(child.item.type)
				&& additionPlace(table.item, child.item.type) === 'bar');
			if (serving && additions.length) {
				barAdditions.set(serving, (barAdditions.get(serving) || []).concat(additions));
			}
		}
	}

	/**
	 * Группы «горизонтальная, если возможно», которым не хватило ширины, становятся вертикальными.
	 *
	 * Платформа не переносит лишние элементы на следующую строку: она кладёт группу целиком в
	 * столбик. Ширину знает только браузер, поэтому меряем уже уложенную строку.
	 */
	function foldTightGroups(host) {
		for (const group of host.querySelectorAll('.pv-group.is-if-possible')) {
			group.classList.remove('is-folded');
			group.classList.add('is-horizontal');
			group.classList.remove('is-vertical');
		}
		// Мерить надо от внешних групп к вложенным: свёрнутая внешняя меняет ширину вложенным.
		for (const group of host.querySelectorAll('.pv-group.is-if-possible')) {
			if (group.scrollWidth > group.clientWidth + 1) {
				group.classList.remove('is-horizontal');
				group.classList.add('is-vertical', 'is-folded');
			}
		}
		// Свернувшаяся группа стала многострочной, и её заголовок уходит наверх.
		for (const framed of host.querySelectorAll('.pv-groupbox')) {
			placeGroupTitle(framed);
		}
	}

	/**
	 * Общая колонка заголовков групп.
	 *
	 * Заголовок, вставший слева в строку, платформа держит колонкой на всех таких соседей: содержимое
	 * групп начинается от одной границы, хотя заголовки разной длины. Ширину задаёт самый длинный
	 * заголовок, а стоят они в колонке слева, в отличие от подписей полей.
	 *
	 * Сторону заголовка решает `foldTightGroups`, поэтому ширины сперва снимаем: свернувшаяся группа
	 * уводит заголовок наверх и из колонки выходит.
	 */
	function alignGroupTitles(host) {
		for (const title of host.querySelectorAll('.pv-group-title')) {
			title.style.width = '';
		}
		const families = new Map();
		for (const framed of host.querySelectorAll('.pv-groupbox.is-title-left')) {
			const family = framed.parentElement;
			if (family) {
				families.set(family, (families.get(family) || []).concat(framed.firstElementChild));
			}
		}
		for (const titles of families.values()) {
			if (titles.length < 2) {
				continue;
			}
			let width = 0;
			for (const title of titles) {
				width = Math.max(width, title.getBoundingClientRect().width);
			}
			for (const title of titles) {
				title.style.width = Math.ceil(width) + 'px';
			}
		}
	}

	/**
	 * Общая колонка подписей у соседних элементов.
	 *
	 * Поля соседей начинаются от общей границы, а подпись встаёт к тому краю колонки, который назван
	 * в выравнивании дочерних элементов. Ширину колонки задаёт самая длинная подпись, поэтому меряем
	 * их по месту: знаки шрифта формы разной ширины, а колонка должна вместить самую длинную подпись
	 * целиком.
	 */
	function alignLabelColumns(host) {
		const inner = new Set();
		const through = throughAlignColumns(host, inner);
		for (const group of host.querySelectorAll('.pv-group.is-vertical')) {
			if (inner.has(group) || through.has(group) || group.classList.contains('is-align-none')) {
				continue;
			}
			applyLabelColumn(columnLabels(group, [], inner), titlesSide(group));
		}
	}

	/** Сторона подписи в общей колонке: её задаёт группа, у которой эта колонка собралась. */
	function titlesSide(group) {
		return group.dataset.titles === 'right' ? 'right' : 'left';
	}

	/**
	 * Сквозное выравнивание: группы-соседи со значением «использовать» держат одну общую колонку.
	 *
	 * Общую границу задаёт самая длинная подпись среди таких групп. Соседи со значениями «не
	 * использовать» и «авто» и группа без записанного свойства в общую колонку не идут: каждая из них
	 * считает свою.
	 */
	function throughAlignColumns(host, inner) {
		const families = new Map();
		for (const group of host.querySelectorAll('.pv-group.is-vertical[data-through="use"]')) {
			// Группа с рамкой или фоном лежит в обёртке с заголовком, и соседи у неё общие с этой обёрткой.
			const slot = group.parentElement && (group.parentElement.classList.contains('pv-groupbox')
				|| group.parentElement.classList.contains('pv-group-separated'))
				? group.parentElement
				: group;
			const family = slot.parentElement;
			if (!family || group.classList.contains('is-align-none')) {
				continue;
			}
			families.set(family, (families.get(family) || []).concat(group));
		}
		const done = new Set();
		for (const groups of families.values()) {
			const labels = [];
			for (const group of groups) {
				done.add(group);
				columnLabels(group, labels, inner);
			}
			// Колонка у соседей общая, поэтому и сторона подписи в ней одна: её задаёт первый сосед.
			applyLabelColumn(labels, titlesSide(groups[0]));
		}
		return done;
	}

	/** Подписи одной колонки: ширину задаёт самая длинная, а сторону - выравнивание группы. */
	function applyLabelColumn(labels, side) {
		if (labels.length < 2) {
			return;
		}
		let width = 0;
		for (const label of labels) {
			width = Math.max(width, label.getBoundingClientRect().width);
		}
		for (const label of labels) {
			label.classList.add('is-aligned');
			label.classList.toggle('is-titles-right', side === 'right');
			label.style.width = Math.ceil(width) + 'px';
		}
	}

	/**
	 * Подписи одной колонки.
	 *
	 * Строку вертикальной группы начинает либо само поле, либо первый элемент вложенной
	 * горизонтальной группы. Группа без рамки и отступа стоит на том же месте, что и соседи, поэтому
	 * её подписи идут в колонку внешней группы; отделённая рамкой или отступом заводит свою.
	 */
	function columnLabels(group, labels, inner) {
		for (const row of group.children) {
			if (row.classList.contains('pv-group-title')) {
				continue;
			}
			if (row.classList.contains('is-vertical') && plainGroup(row)) {
				inner.add(row);
				// Группа без общей колонки своих подписей во внешнюю колонку не отдаёт.
				if (!row.classList.contains('is-align-none')) {
					columnLabels(row, labels, inner);
				}
				continue;
			}
			const label = leadingLabel(row);
			if (label) {
				labels.push(label);
			}
		}
		return labels;
	}

	/** Подпись, с которой начинается строка: у поля своя, у горизонтальной группы - первого элемента. */
	function leadingLabel(row) {
		if (row.classList.contains('pv-field')) {
			const label = row.firstElementChild;
			return row.classList.contains('is-title-left') && label ? label : null;
		}
		if (row.classList.contains('is-horizontal') && plainGroup(row)) {
			for (const child of row.children) {
				if (!child.classList.contains('pv-group-title')) {
					return leadingLabel(child);
				}
			}
		}
		return null;
	}

	/** Группа, элементы которой платформа не сдвигает относительно соседей. */
	function plainGroup(box) {
		return box.classList.contains('pv-group')
			&& !box.classList.contains('is-framed')
			&& !box.classList.contains('is-margined');
	}

	/** Ширина в знаках: платформа отмеряет её средним знаком шрифта формы. */
	function widthPx(width) {
		return Math.max(40, Number(width) * 8) + 'px';
	}

	/** Растяжение по горизонтали; пусто у видов, где такого свойства нет: флажок, переключатель. */
	function stretchValue(item) {
		return effective(item, 'HorizontalStretch', item.horizontalStretch);
	}

	/**
	 * Элемент может занять свободное место строки.
	 *
	 * Записанная ширина отменяет растяжение: элемент занимает ровно её. Надпись, картинку и кнопку
	 * платформа держит по размеру содержимого, поэтому им место достаётся только с растяжением,
	 * записанным в файле. Незаписанное свойство решает умолчание вида: у таблицы оно уже растянутое,
	 * у поля - «авто», и место такому полю достаётся, а группе со значением «авто» нет.
	 */
	function canStretch(item) {
		if (item.horizontalStretch === 'true') {
			return true;
		}
		if (item.width) {
			return false;
		}
		if (item.horizontalStretch === 'false' || CONTENT_SIZED_TYPES.has(item.type)) {
			return false;
		}
		const value = stretchValue(item);
		if (value === undefined || value === 'false') {
			return false;
		}
		return value === 'true' || !CONTAINER_TYPES.has(item.type);
	}

	/**
	 * Свободное место строки достаётся растянутым элементам, и они делят его поровну.
	 *
	 * Доставшуюся долю растянутое поле занимает целиком: два одинаковых растянутых поля делят строку
	 * ровно пополам, и рамка каждого идёт во всю его половину. Элемент с записанной шириной и
	 * элемент со снятым растяжением в дележе не участвуют: их ширину задаёт файл, и стоят они подряд
	 * от левого края, а незанятое место остаётся в конце строки.
	 */
	function stretchRow(children, boxes) {
		for (let i = 0; i < children.length; i += 1) {
			const childItem = children[i].item;
			if (canStretch(childItem)) {
				boxes[i].style.flex = '1 1 auto';
				boxes[i].style.minWidth = childItem.width && childItem.horizontalStretch === 'true'
					? widthPx(childItem.width)
					: '0';
				boxes[i].classList.add('is-stretched');
			}
			// В строке высоту делить не с кем: растянутый элемент занимает её целиком.
			if (canStretchDown(children[i])) {
				boxes[i].style.alignSelf = 'stretch';
			}
		}
	}

	/**
	 * Элемент может занять свободную высоту.
	 *
	 * Записанная высота растяжение отменяет. Со значением «авто» высоту набирает не сам элемент, а
	 * его содержимое: контейнер тянется вслед за вложенным элементом, который тянется, а поле
	 * остаётся в одну строку. У таблицы и поля табличного документа умолчание вида уже растянутое,
	 * поэтому свободную высоту формы платформа отдаёт им и без записанного свойства.
	 */
	function canStretchDown(node) {
		const item = node.item;
		if (item.height) {
			return false;
		}
		if (item.verticalStretch === 'true') {
			return true;
		}
		if (item.verticalStretch === 'false' || CONTENT_SIZED_TYPES.has(item.type)) {
			return false;
		}
		const value = effective(item, 'VerticalStretch', item.verticalStretch);
		if (value === undefined || value === 'false') {
			return false;
		}
		if (value === 'true') {
			return true;
		}
		return CONTAINER_TYPES.has(item.type) && renderedChildren(node).some(canStretchDown);
	}

	/**
	 * Свободная высота столбца достаётся растянутым элементам, и они делят её поровну.
	 *
	 * Таблица занимает всё, что осталось от полей, и отжимает нижнюю строку формы к низу. Без
	 * растянутого элемента высота остаётся внизу: столбик полей стоит сверху.
	 */
	function stretchColumn(children, boxes) {
		for (let i = 0; i < children.length; i += 1) {
			if (canStretchDown(children[i])) {
				boxes[i].style.flex = '1 1 auto';
				boxes[i].classList.add('is-stretched-down');
			}
		}
	}

	/**
	 * Дети, которые попадают на форму.
	 *
	 * У группы страниц это содержимое открытой закладки: остальные страницы платформа не рисует, и
	 * высоту формы задаёт та, что видна.
	 */
	function renderedChildren(node) {
		const children = visibleNodes(node.children);
		if (node.item.type !== 'Pages') {
			return children;
		}
		const representation = effective(node.item, 'PagesRepresentation', written(node.item, 'PagesRepresentation'));
		const pages = children.filter((child) => child.item.type === 'Page');
		if (representation === 'None' || pages.length === 0) {
			return children;
		}
		const active = activePageKey(node.key, pages);
		return children.filter((child) => child.item.type !== 'Page' || child.key === active);
	}

	function previewNode(node) {
		const item = node.item;
		const type = item.type;
		let box;
		if (type === 'Pages') {
			box = previewPages(node);
		} else if (type === 'UsualGroup' || type === 'Page' || type === 'ColumnGroup') {
			box = previewGroup(node);
		} else if (type === 'LabelField') {
			box = previewLabelField(node);
		} else if (type === 'CommandBar' || type === 'AutoCommandBar' || type === 'ButtonGroup') {
			box = previewCommandBar(node);
		} else if (type === 'Popup') {
			// Подменю платформа рисует одной кнопкой, а его содержимое раскрывает только нажатием.
			box = element('button', 'pv-button', buttonLabel(item) + ' ▾');
		} else if (type === 'Table') {
			box = previewTable(node);
		} else if (type === 'SearchStringAddition' || type === 'SearchControlAddition' || type === 'ViewStatusAddition') {
			box = previewAddition(node);
		} else if (type === 'Button') {
			const rep = effective(item, 'Representation', written(item, 'Representation'));
			const cmdName = (item.properties && item.properties.CommandName) || '';
			const stdCmd = extractStandardCommandName(cmdName);
			const label = buttonLabel(item);
			if (rep === 'Picture') {
				box = element('button', 'pv-button is-picture');
				box.append(commandIcon(stdCmd));
				box.title = label || item.name || 'Кнопка';
			} else {
				box = element('button', 'pv-button');
				if (stdCmd && COMMAND_ICON_SHAPES[stdCmd] && rep !== 'Text') {
					box.append(commandIcon(stdCmd));
				}
				if (label) {
					box.append(document.createTextNode(label));
				} else if (!box.firstChild) {
					box.append(commandIcon(stdCmd));
					box.classList.add('is-picture');
					box.title = item.name || 'Кнопка';
				}
			}
			if (effective(item, 'DefaultButton', written(item, 'DefaultButton')) === 'true') {
				box.classList.add('is-default');
			}
		} else if (type === 'LabelDecoration' || type === 'PictureDecoration') {
			box = element('div', 'pv-decoration', item.title || item.name);
		} else if (type === 'CheckBoxField') {
			box = previewCheckBox(node);
		} else if (type === 'RadioButtonField') {
			box = previewRadioButtons(node);
		} else if (type) {
			box = previewField(node);
		} else {
			box = element('div', 'pv-unknown', item.name);
		}
		box.dataset.nodeKey = node.key;
		if (item.name) {
			box.dataset.itemName = item.name;
		}
		if (type === 'Button' || type === 'Popup') {
			box.classList.add('pv-btn');
		} else if (!box.classList.contains('pv-group') && !box.classList.contains('pv-table')) {
			box.classList.add('pv-item');
		}
		// Ширину поля берёт на себя его управляющая часть: заголовок платформа считает отдельно.
		if (item.width && !box.classList.contains('pv-field')) {
			if (item.horizontalStretch === 'true') {
				box.style.minWidth = widthPx(item.width);
			} else {
				box.style.flex = 'none';
				box.style.width = widthPx(item.width);
			}
		}
		if (state.selected === node.key) {
			box.classList.add('pv-selected');
		}
		const formItemVisible = item.visible;
		if (formItemVisible === false) {
			box.classList.add('pv-hidden');
		}
		applyConditionalAppearancePreview(box, item);
		box.addEventListener('click', (event) => {
			event.stopPropagation();
			select(node.key);
		});
		box.addEventListener('contextmenu', (event) => showContextMenu(event, node));
		if (canEditAttributes && !SERVICE_TYPES.has(type)) {
			if (item.name && !isAuxNode(node)) {
				box.draggable = true;
				box.addEventListener('dragstart', (event) => {
					event.stopPropagation();
					draggingItemName = item.name;
					draggingNodeKey = node.key;
					box.classList.add('pv-dragging');
					if (event.dataTransfer) {
						event.dataTransfer.effectAllowed = 'move';
						event.dataTransfer.setData('text/plain', item.name);
					}
				});
				box.addEventListener('dragend', (event) => {
					event.stopPropagation();
					draggingItemName = null;
					draggingNodeKey = null;
					box.classList.remove('pv-dragging');
					const pvHost = document.getElementById('preview');
					if (pvHost) { clearDropIndicators(pvHost); }
				});
			}
			box.addEventListener('dragover', (event) => {
				if (!draggingItemName && !draggingDataAttr && !draggingCommand) { return; }
				if (draggingItemName && draggingItemName === item.name) { return; }
				if (draggingNodeKey && node.key.startsWith(draggingNodeKey + '/')) { return; }
				const rect = box.getBoundingClientRect();
				const relY = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
				const isContainer = CONTAINER_ITEM_TYPES.has(type);
				let mode = 'after';
				if (isContainer) {
					mode = (type === 'AutoCommandBar' || type === 'CommandBar' || type === 'ButtonGroup')
						? 'into'
						: (relY < 0.25 ? 'before' : relY > 0.75 ? 'after' : 'into');
				} else {
					mode = relY < 0.5 ? 'before' : 'after';
				}
				const targetContainerType = mode === 'into'
					? (type || 'Form')
					: parentContextOfNode(node).containerType;
				if (!canAcceptDraggedPayload(targetContainerType, findDraggingItemType())) {
					return;
				}
				event.preventDefault();
				event.stopPropagation();
				const pvHost = document.getElementById('preview');
				if (pvHost) { clearDropIndicators(pvHost); }
				box.classList.add('pv-drop-' + mode);
				box.dataset.pvDropMode = mode;
			});
			box.addEventListener('dragleave', (event) => {
				event.stopPropagation();
				box.classList.remove('pv-drop-before', 'pv-drop-after', 'pv-drop-into');
			});
			box.addEventListener('drop', (event) => {
				if (!draggingItemName && !draggingDataAttr && !draggingCommand) { return; }
				if (draggingItemName && draggingItemName === item.name) { return; }
				if (draggingNodeKey && node.key.startsWith(draggingNodeKey + '/')) { return; }
				const mode = box.dataset.pvDropMode || (CONTAINER_ITEM_TYPES.has(type) ? 'into' : 'after');
				const targetContainerType = mode === 'into'
					? (type || 'Form')
					: parentContextOfNode(node).containerType;
				if (!canAcceptDraggedPayload(targetContainerType, findDraggingItemType())) {
					return;
				}
				event.preventDefault();
				event.stopPropagation();
				const pvHost = document.getElementById('preview');
				if (pvHost) { clearDropIndicators(pvHost); }
				executeDropOnTarget(node, mode);
			});
		}
		return box;
	}

	// Без заголовка платформа показывает синоним реквизита; его в форме нет, поэтому берём имя
	// элемента - оно совпадает с тем, что видно в конфигураторе, в отличие от английского пути к данным.
	function fieldLabel(item) {
		if (item.title) {
			return item.title;
		}
		const synonym = dataPathTitles[item.dataPath];
		if (synonym) {
			return synonym;
		}
		if (item.name) {
			return item.name;
		}
		const parts = String(item.dataPath || '').split('.');
		return parts[parts.length - 1];
	}

	/**
	 * Подпись кнопки: заголовок, иначе синоним команды.
	 * Имя команды записано ссылкой, поэтому ищем и по ней целиком, и по хвосту `Command.<Имя>`.
	 */
	function buttonLabel(item) {
		if (item.title) {
			return item.title;
		}
		const command = item.properties && item.properties.CommandName;
		if (command) {
			const tail = command.slice(command.indexOf('Command.'));
			const synonym = commandTitles[tableCommandKey(command)] || commandTitles[command] || commandTitles[tail];
			if (synonym) {
				return synonym;
			}
		}
		return item.name;
	}

	/**
	 * Ключ подписи стандартной команды таблицы.
	 *
	 * Записана она через сам элемент - `Form.Item.<Таблица>.StandardCommand.<Имя>`, - а подпись у
	 * такой команды одна на все таблицы, поэтому имя таблицы из ключа выпадает. Команда, записанная
	 * иначе, ключа не получает.
	 */
	function tableCommandKey(command) {
		const at = String(command).indexOf('.StandardCommand.');
		if (at < 0 || !String(command).startsWith('Form.Item.')) {
			return '';
		}
		return 'Form.Item' + String(command).slice(at);
	}

	/**
	 * Какие стандартные команды таблицы форма положила своими кнопками.
	 *
	 * Второй раз платформа их в панель не набирает, а кнопка может лежать где угодно, не только в
	 * самой панели таблицы, поэтому форма обходится целиком до отрисовки.
	 */
	function collectTableCommands(nodes) {
		for (const node of nodes) {
			const command = String((node.item.properties && node.item.properties.CommandName) || '');
			const at = command.indexOf('.StandardCommand.');
			if (at >= 0 && command.startsWith('Form.Item.')) {
				const table = command.slice('Form.Item.'.length, at);
				if (!tablePlacedCommands.has(table)) {
					tablePlacedCommands.set(table, new Set());
				}
				tablePlacedCommands.get(table).add(command.slice(at + '.StandardCommand.'.length));
			}
			collectTableCommands(node.children || []);
		}
	}

	/**
	 * Панели и группы кнопок с записанным источником команд: чей набор в них ложится.
	 *
	 * Источник `Form` берёт набор самой формы, `Item.<Таблица>` - набор этой таблицы. Панель формы
	 * своим автозаполнением занята тем же набором, и когда она его уже показывает, источник его не
	 * повторяет: платформа кладёт набор один раз. Прочие источники, вроде общих команд конфигурации,
	 * остаются без набора: он не снят.
	 *
	 * @param formBarFilled Панель самой формы уже наполняется платформой.
	 */
	function collectCommandSources(nodes, formBarFilled) {
		const kindOfTable = new Map();
		const tables = (list) => {
			for (const node of list) {
				if (node.item.type === 'Table' && node.item.name) {
					kindOfTable.set(String(node.item.name), tableKinds[String(node.item.dataPath || '')]);
				}
				tables(node.children || []);
			}
		};
		tables(nodes);
		const walk = (list) => {
			for (const node of list) {
				const source = String(written(node.item, 'CommandSource') || '');
				if (source === 'Form' && !formBarFilled) {
					formSourceBars.add(node.item);
				} else if (source.indexOf('Item.') === 0) {
					const table = source.slice('Item.'.length);
					const kind = kindOfTable.get(table);
					if (kind) {
						tableBarKinds.set(node.item, kind);
						tableBarNames.set(node.item, table);
					}
				}
				walk(node.children || []);
			}
		};
		walk(nodes);
	}

	// Текст рядом с переключателем и флажком платформа берёт из списка выбора, а не из заголовка.
	function choiceLabel(item) {
		return item.choicePresentation || item.title || fieldLabel(item);
	}

	/**
	 * Кнопка выбора, которую платформа даёт полю по типу реквизита формы.
	 *
	 * У даты это календарь, у перечисления - список, у прочих ссылочных типов - «…».
	 * Тип реквизита объекта модель формы не отдаёт, поэтому такому полю кнопка не достаётся.
	 */
	function autoChoiceKind(dataPath) {
		const types = dataTypes.get(dataPath);
		if (!types || types.length === 0) {
			return '';
		}
		if (types.some((type) => type.indexOf('xs:date') === 0)) {
			return 'calendar';
		}
		if (types.some((type) => type.indexOf('EnumRef.') >= 0)) {
			return 'list';
		}
		if (types.some((type) => type.indexOf('Ref.') > 0)) {
			return 'choice';
		}
		return '';
	}

	/** Виды кнопок, которые платформа нарисует справа от поля. */
	function fieldButtons(item) {
		const auto = autoChoiceKind(item.dataPath);
		const kinds = [];
		const add = (kind) => {
			if (kind && kinds.indexOf(kind) < 0) {
				kinds.push(kind);
			}
		};
		for (const pair of FIELD_BUTTONS) {
			const value = effective(item, pair[0], written(item, pair[0]));
			if (value === 'true') {
				add(pair[1] === 'choice' && auto === 'calendar' ? 'calendar' : pair[1]);
			} else if (value === 'auto' && pair[0] === 'ChoiceButton') {
				add(auto);
			}
		}
		return kinds;
	}

	function fieldButton(kind) {
		const box = element('span', 'pv-field-button');
		box.title = FIELD_BUTTON_TITLES[kind] || '';
		if (kind === 'calendar') {
			box.append(icon('calendar'));
		} else {
			box.textContent = FIELD_BUTTON_GLYPHS[kind] || '';
		}
		return box;
	}

	function titleSide(item) {
		return TITLE_SIDES[effective(item, 'TitleLocation', item.titleLocation)] || 'left';
	}

	/**
	 * Заголовок поля; отдаёт признак того, что заголовок есть.
	 *
	 * Стороны платформа отрабатывает все: слева и сверху заголовок идёт перед полем, справа и снизу
	 * после него. Двоеточие она ставит только там, где заголовок стоит перед полем.
	 *
	 * Строку с заголовком слева отмечаем: такие подписи платформа выстраивает в общую колонку,
	 * а заголовок сверху, справа или снизу стоит по-своему и в колонку не идёт.
	 */
	function appendFieldLabel(row, item, control) {
		const side = titleSide(item);
		if (side === 'none') {
			return false;
		}
		const label = element('span', 'pv-label' + (side === 'right' || side === 'bottom' ? ' is-bare' : ''),
			fieldLabel(item));
		row.classList.add('is-title-' + side);
		if ((side === 'right' || side === 'bottom') && control) {
			row.append(control);
			row.append(label);
			return true;
		}
		row.append(label);
		if (control) {
			row.append(control);
		}
		return true;
	}

	function previewField(node) {
		const row = element('div', 'pv-field');
		const control = element('div', 'pv-control');
		control.append(element('div', 'pv-input', ''));
		for (const kind of fieldButtons(node.item)) {
			control.append(fieldButton(kind));
		}
		if (node.item.width) {
			if (node.item.horizontalStretch === 'true') {
				control.style.minWidth = widthPx(node.item.width);
			} else {
				control.style.flex = 'none';
				control.style.width = widthPx(node.item.width);
			}
		}
		if (!appendFieldLabel(row, node.item, control)) {
			row.append(control);
		}
		return row;
	}

	function previewCheckBox(node) {
		const row = element('div', 'pv-field');
		const control = element('div', 'pv-control');
		const check = element('span', 'pv-checkbox');
		check.append(element('span', 'pv-checkbox-box'));
		const hasTitle = titleSide(node.item) !== 'none';
		const choiceText = node.item.choicePresentation || (!hasTitle ? choiceLabel(node.item) : '');
		if (choiceText) {
			check.append(element('span', 'pv-checkbox-text', choiceText));
		}
		control.append(check);
		if (!appendFieldLabel(row, node.item, control)) {
			row.append(control);
		}
		return row;
	}

	function previewRadioButtons(node) {
		const row = element('div', 'pv-field');
		const control = element('div', 'pv-control');
		const tumbler = element('div', 'pv-tumbler');
		tumbler.append(element('span', 'pv-tumbler-item is-active', choiceLabel(node.item) || 'Вариант 1'));
		tumbler.append(element('span', 'pv-tumbler-item', 'Вариант 2'));
		control.append(tumbler);
		if (!appendFieldLabel(row, node.item, control)) {
			row.append(control);
		}
		return row;
	}

	/**
	 * Поле надписи платформа рисует текстом, а не полем ввода.
	 *
	 * Значение подставляется при работе формы, поэтому в превью от надписи остаётся только
	 * заголовок; надпись без заголовка места не занимает.
	 */
	function previewLabelField(node) {
		const row = element('div', 'pv-field pv-labelfield');
		if (!appendFieldLabel(row, node.item)) {
			row.classList.add('is-empty');
		}
		return row;
	}

	/** Строка поиска и состояние просмотра платформа рисует прямо в командной панели. */
	function previewAddition(node) {
		const box = element('div', 'pv-addition');
		const type = node.item.type;
		const text = type === 'SearchStringAddition' ? 'Поиск (Ctrl+F)' : typeLabel(type);
		box.append(element('span', 'pv-addition-text', text));
		return box;
	}

	/** Как платформа выделяет группу: рамкой с заголовком, фоном, линией или отступом. */
	function groupDecoration(representation) {
		if (representation === 'GroupBox') {
			return ' is-framed';
		}
		if (representation === 'StrongSeparation' || representation === 'NormalSeparation'
			|| representation === 'WeakSeparation') {
			return ' is-separated';
		}
		if (representation === 'Line') {
			return ' is-lined';
		}
		if (representation === 'Margin') {
			return ' is-margined';
		}
		return '';
	}

	/**
	 * Как платформа укладывает группу по свойству `Group`.
	 *
	 * Значения расходятся тем, что происходит, когда элементы в строку не влезают:
	 * «всегда горизонтальная» держит строку и раздвигает форму, «горизонтальная» переносит лишнее
	 * на следующую строку, а «по возможности горизонтальная» бросает строку целиком и становится
	 * вертикальной. Влезают элементы или нет, видно только по месту, поэтому такую группу помечаем,
	 * а разбирается с ней `foldTightGroups` после укладки.
	 */
	function groupLayout(group) {
		if (group === 'AlwaysHorizontal') {
			return 'is-horizontal is-nowrap';
		}
		if (group === 'Horizontal') {
			return 'is-horizontal';
		}
		if (group === 'HorizontalIfPossible') {
			return 'is-horizontal is-nowrap is-if-possible';
		}
		return 'is-vertical';
	}

	/**
	 * Выравнивание дочерних элементов группы по свойству `ChildrenAlign`.
	 *
	 * Со значением «нет» платформа общую колонку подписей не заводит: поле идёт сразу за своей
	 * подписью. Значения, начинающиеся с `ItemsRight`, прижимают сами поля к правому краю группы.
	 */
	function childrenAlign(item) {
		return alignClass(effective(item, 'ChildrenAlign', written(item, 'ChildrenAlign')));
	}

	function alignClass(value) {
		if (value === 'None') {
			return ' is-align-none';
		}
		return String(value || '').indexOf('ItemsRight') === 0 ? ' is-items-right' : '';
	}

	/**
	 * Сторона, к которой платформа прижимает заголовок в общей колонке.
	 *
	 * Имя значения называет обе стороны сразу: `ItemsLeftTitlesLeft` это «элементы слева, заголовки
	 * слева», то есть заголовок встаёт по левому краю колонки. К правому краю его прижимают только
	 * значения с «заголовки справа»; со значением «авто» платформа ставит заголовки слева.
	 */
	function markTitlesSide(box, value) {
		if (String(value || '').indexOf('TitlesRight') >= 0) {
			box.dataset.titles = 'right';
		}
	}

	function previewGroup(node) {
		const group = effective(node.item, 'Group', node.item.group);
		const layout = groupLayout(group);
		const horizontal = layout.indexOf('is-horizontal') === 0;
		const representation = effective(node.item, 'Representation', node.item.representation);
		const decoration = groupDecoration(representation);
		const box = element('div', 'pv-group ' + layout + decoration + childrenAlign(node.item));
		markTitlesSide(box, effective(node.item, 'ChildrenAlign', written(node.item, 'ChildrenAlign')));
		if (effective(node.item, 'ThroughAlign', written(node.item, 'ThroughAlign')) === 'Use') {
			box.dataset.through = 'use';
		}
		const children = visibleNodes(node.children);
		const boxes = children.map((child) => previewNode(child));
		if (horizontal) {
			stretchRow(children, boxes);
		} else {
			stretchColumn(children, boxes);
		}
		for (const child of boxes) {
			box.append(child);
		}
		const showTitle = effective(node.item, 'ShowTitle', node.item.showTitle);
		if (decoration === ' is-separated' && node.item.title && showTitle === 'true') {
			const wrap = element('div', 'pv-group-separated');
			wrap.append(element('div', 'pv-group-title', node.item.title));
			wrap.append(box);
			return wrap;
		}
		if (!node.item.title || showTitle === 'false' || decoration !== ' is-framed') {
			return box;
		}
		const framed = element('div', 'pv-groupbox');
		if (effective(node.item, 'United', written(node.item, 'United')) === 'false') {
			framed.dataset.titleLeft = 'true';
		}
		framed.append(element('div', 'pv-group-title', node.item.title));
		framed.append(box);
		placeGroupTitle(framed);
		return framed;
	}

	/**
	 * Сторона заголовка группы с рамкой.
	 *
	 * Слева в ту же строку платформа ставит его только у группы со снятым объединением, содержимое
	 * которой лежит в одну строку. В остальных случаях заголовок стоит сверху, а слева от содержимого
	 * идёт вертикальная линия. Уложилось содержимое в строку или свернулось в столбик, видно только
	 * по месту, поэтому сторону пересчитывает `foldTightGroups` после укладки.
	 */
	function placeGroupTitle(framed) {
		const content = framed.lastElementChild;
		const left = framed.dataset.titleLeft === 'true' && content.classList.contains('is-horizontal');
		framed.classList.toggle('is-title-left', left);
		framed.classList.toggle('is-title-top', !left);
	}

	/**
	 * Страницы: ряд закладок, содержимое только у открытой.
	 *
	 * Отображение закладок выключают свойством `PagesRepresentation`: со значением `None` платформа
	 * рисует страницы подряд, поэтому такая группа остаётся обычной.
	 */
	function previewPages(node) {
		const representation = effective(node.item, 'PagesRepresentation', written(node.item, 'PagesRepresentation'));
		const children = visibleNodes(node.children);
		const pages = children.filter((child) => child.item.type === 'Page');
		if (representation === 'None' || pages.length === 0) {
			return previewGroup(node);
		}
		const box = element('div', 'pv-pages is-' + tabsSide(representation));
		const active = activePageKey(node.key, pages);
		const strip = element('div', 'pv-tabs');
		for (const page of pages) {
			const tab = element('button', 'pv-tab' + (page.key === active ? ' is-active' : ''), fieldLabel(page.item));
			tab.type = 'button';
			const pageVisible = page.item.visible;
			if (pageVisible === false) {
				tab.classList.add('pv-hidden');
			}
			tab.addEventListener('click', (event) => {
				event.stopPropagation();
				state.activePage.set(node.key, page.key);
				select(page.key);
			});
			strip.append(tab);
		}
		box.append(strip);
		const body = element('div', 'pv-pages-body');
		const shown = children.filter((child) => child.item.type !== 'Page' || child.key === active);
		const boxes = shown.map((child) => previewNode(child));
		stretchColumn(shown, boxes);
		for (const child of boxes) {
			body.append(child);
		}
		box.append(body);
		return box;
	}

	/** Сторона, с которой платформа рисует закладки страниц. */
	function tabsSide(representation) {
		if (representation === 'TabsOnBottom') {
			return 'bottom';
		}
		if (representation === 'TabsOnLeftHorizontal') {
			return 'left';
		}
		if (representation === 'TabsOnRightHorizontal') {
			return 'right';
		}
		return 'top';
	}

	/** Открытая закладка: выбранная пользователем, иначе первая страница. */
	function activePageKey(pagesKey, pages) {
		const chosen = state.activePage.get(pagesKey);
		if (chosen && pages.some((page) => page.key === chosen)) {
			return chosen;
		}
		return pages[0].key;
	}

	/**
	 * Командная панель: слева кнопки, справа «Еще» и стандартные команды правой части.
	 *
	 * Подменю «Еще» платформа держит у автоматической командной панели: туда уходят и команды,
	 * которые она набирает сама, и кнопки с расположением в подменю. В самой панели такой кнопки
	 * не видно, поэтому в превью её тоже нет.
	 */
	function previewCommandBar(node) {
		const box = element('div', 'pv-commandbar' + commandBarAlign(node.item));
		const right = [];
		// Набранные платформой команды стоят перед записанными кнопками, кроме помеченных стороной.
		const filled = autoFilled(node.item) ? standardCommandButtons(node.item) : null;
		if (filled) {
			for (const button of filled.before) {
				box.append(button);
			}
			right.push(...filled.right);
			if (filled.before.length + filled.after.length + filled.right.length === 0
				&& !knowsStandardCommands(node.item)) {
				box.append(standardCommandsNote());
			}
		}
		let inSubmenu = 0;
		for (const child of visibleNodes(node.children)) {
			if (effective(child.item, 'LocationInCommandBar', written(child.item, 'LocationInCommandBar')) === 'InAdditionalSubmenu') {
				inSubmenu += 1;
				continue;
			}
			if (atRightOfCommandBar(child.item)) {
				right.push(previewNode(child));
				continue;
			}
			box.append(previewNode(child));
		}
		for (const button of filled ? filled.after : []) {
			box.append(button);
		}
		// Строка поиска таблицы стоит в панели, у правого края: своей строкой платформа её не рисует.
		const additions = barAdditions.get(node.item) || [];
		if (additions.length) {
			const tail = element('div', 'pv-commandbar-additions');
			for (const addition of additions) {
				tail.append(previewNode(addition));
			}
			box.append(tail);
		}
		if (hasMoreMenu(node.item, inSubmenu, node.children)) {
			box.append(element('span', 'pv-commandbar-more', 'Еще ▾'));
		}
		if (right.length) {
			const tail = element('div', 'pv-commandbar-right');
			for (const button of right) {
				tail.append(button);
			}
			box.append(tail);
		}
		// Панель без кнопок платформа не рисует: наполнять её нечем, и места она не занимает.
		if (box.childElementCount === 0) {
			box.classList.add('is-empty');
		}
		return box;
	}

	/**
	 * Кнопки, которыми платформа наполняет панель самой формы.
	 *
	 * Набор приходит от нативного движка по виду главного реквизита формы, а у панели таблицы - по виду
	 * её данных; из него уже вычтены команды, которые форма положила своими кнопками. Группа кнопок
	 * берёт набор того источника команд, который у неё записан.
	 *
	 * Команды панели таблицы записаны через сам элемент и подписаны своим словарём, поэтому имя
	 * команды приводится к ключу той панели, в которую кнопка встаёт.
	 *
	 * Кнопки расходятся на три части: перед записанными кнопками панели, после них и у правого
	 * края. Сторону задаёт сам набор, а правый край - список стандартных команд правой части.
	 */
	function standardCommandButtons(item) {
		const before = [];
		const after = [];
		const right = [];
		const prefix = ownsFormSet(item) ? 'Form.StandardCommand.' : 'Form.Item.StandardCommand.';
		for (const button of standardCommandSet(item)) {
			const name = button.command ? prefix + button.command : '';
			const label = button.label || commandTitles[name] || button.command || '';
			let box;
			if (!label || button.representation === 'Picture') {
				box = element('button', 'pv-button is-standard is-picture');
				box.append(commandIcon(button.command || ''));
				box.title = label
					? label + ' (кнопка платформы со значком)'
					: 'Кнопка со значком: команду по ней не назвать';
			} else {
				box = element('button', 'pv-button is-standard');
				if (button.command && COMMAND_ICON_SHAPES[button.command]) {
					box.append(commandIcon(button.command));
				}
				box.append(document.createTextNode(button.submenu ? label + ' ▾' : label));
				box.title = 'Кнопку ставит платформа: в файле формы её нет';
			}
			if (button.defaultButton) {
				box.classList.add('is-default');
			}
			box.addEventListener('click', (ev) => {
				ev.stopPropagation();
				state.selected = null;
				for (const el of document.querySelectorAll('.pv-selected, .tree-row.is-selected')) {
					el.classList.remove('pv-selected', 'is-selected');
				}
				box.classList.add('pv-selected');
				vscode.postMessage({
					type: 'selectStandardCommand',
					command: { command: name || button.command || '', label: label, defaultButton: Boolean(button.defaultButton) },
				});
			});
			if (name && commandsAtRight.has(name)) {
				right.push(box);
			} else {
				(button.afterOwnButtons ? after : before).push(box);
			}
		}
		return { before, after, right };
	}

	/** Набор самой формы достаётся её панели и группе кнопок с источником команд «Форма». */
	function ownsFormSet(item) {
		return formOwnBars.has(item) || formSourceBars.has(item);
	}

	/**
	 * Набор, которым платформа наполнит эту панель.
	 *
	 * У панели самой формы набор идёт по виду главного реквизита, у панели таблицы - по виду её
	 * данных. Панель с записанным источником команд берёт набор своего источника.
	 *
	 * Из набора таблицы выпадают команды, которые форма положила своими кнопками: их платформа
	 * второй раз не набирает. У панели формы то же вычитание сделано до отправки в превью.
	 */
	function standardCommandSet(item) {
		if (ownsFormSet(item)) {
			return autoCommandBar;
		}
		const set = tableCommandBar[tableBarKinds.get(item)] || [];
		const placed = tablePlacedCommands.get(tableBarNames.get(item));
		return placed ? set.filter((button) => !button.command || !placed.has(button.command)) : set;
	}

	/**
	 * Набор этой панели снят, пусть даже он пуст.
	 *
	 * Пустым набор бывает и у снятого вида: у обработки без справочной информации в нём не остаётся
	 * ни одной кнопки. Пометка «Стандартные команды» нужна только там, где набора нет вовсе.
	 */
	function knowsStandardCommands(item) {
		if (ownsFormSet(item)) {
			return autoCommandBarKnown;
		}
		const kind = tableBarKinds.get(item);
		return Boolean(kind && tableCommandBar[kind]);
	}

	/**
	 * Кнопка стоит у правого края панели.
	 *
	 * Своего выравнивания у такой кнопки нет, а умолчание у панели левое: правый край ей задаёт
	 * то, что команда стандартная. Набор таких команд формируется нативным движком.
	 */
	function atRightOfCommandBar(item) {
		const command = item.properties && item.properties.CommandName;
		return Boolean(command) && commandsAtRight.has(command);
	}

	/**
	 * Куда панель складывает кнопки: свойство `HorizontalAlign` у автоматической панели и
	 * `HorizontalLocation` у обычной.
	 */
	function commandBarAlign(item) {
		const property = item.type === 'CommandBar' ? 'HorizontalLocation' : 'HorizontalAlign';
		const value = effective(item, property, written(item, property));
		if (value === 'Right') {
			return ' is-align-right';
		}
		return value === 'Center' ? ' is-align-center' : '';
	}

	/**
	 * Пометка о том, что панель наполняет платформа.
	 *
	 * Ставится там, где набор команд неизвестен: у панели таблицы, у группы кнопок с источником
	 * команд и у формы, вид главного реквизита которой не снят. Иначе пустая строка с одним «Еще»
	 * выглядит ошибкой.
	 */
	function standardCommandsNote() {
		const note = element('span', 'pv-commandbar-auto', 'Стандартные команды');
		note.title = 'Состав команд платформа набирает сама по виду формы';
		return note;
	}

	/**
	 * Панель наполняет платформа сама.
	 *
	 * У автоматической панели это её свойство автозаполнения. У обычной панели и у группы кнопок
	 * тем же занят источник команд: с записанным источником платформа кладёт туда его стандартные
	 * команды рядом с кнопками, которые записаны в файле.
	 */
	function autoFilled(item) {
		if (item.type === 'AutoCommandBar') {
			return effective(item, 'Autofill', written(item, 'Autofill')) !== 'false';
		}
		if (item.type !== 'CommandBar' && item.type !== 'ButtonGroup') {
			return false;
		}
		return Boolean(written(item, 'CommandSource'));
	}

	/**
	 * «Еще» есть у панели, которую наполняет платформа: часть набранных команд уходит в подменю.
	 *
	 * Обычная панель с источником команд показывает его так же, как автоматическая. Наполнить
	 * панель платформа может и через лежащую в ней группу кнопок с источником команд: «Еще» тогда
	 * всё равно её, а не группы. Кнопки с записанным расположением в подменю заводят «Еще» и без
	 * наполнения: иначе до них было бы не добраться. Группа кнопок своего «Еще» не заводит: она
	 * лежит внутри панели.
	 */
	function hasMoreMenu(item, inSubmenu, children) {
		if (item.type === 'ButtonGroup') {
			return false;
		}
		if (autoFilled(item) || inSubmenu > 0) {
			return true;
		}
		return (children || []).some((child) => autoFilled(child.item));
	}

	/**
	 * Командную панель таблицы платформа ставит по свойству `CommandBarLocation`.
	 *
	 * С положением «нет» панели не видно совсем: её команды остаются в контекстном меню, а команды
	 * таблицы обычно вынесены отдельной командной панелью формы. Служебные части таблицы платформа
	 * держит в той панели, которая эту таблицу обслуживает: в её собственной, а если та не
	 * показана - в панели самой формы.
	 */
	function previewTable(node) {
		const box = element('div', 'pv-table');
		const location = effective(node.item, 'CommandBarLocation', written(node.item, 'CommandBarLocation'));
		const children = visibleNodes(node.children);
		const bars = children.filter((child) => isBar(child.item.type)
			&& !(location === 'None' && isCommandBar(child.item.type))
			&& (isCommandBar(child.item.type) || ['top', 'bottom'].indexOf(additionPlace(node.item, child.item.type)) >= 0));
		const atBottom = (child) => (isCommandBar(child.item.type)
			? location === 'Bottom'
			: additionPlace(node.item, child.item.type) === 'bottom');
		// Набор панели таблицы идёт по виду её данных: панель узнаёт его по своей таблице.
		const kind = tableKinds[String(node.item.dataPath || '')];
		for (const bar of bars) {
			if (kind && isCommandBar(bar.item.type)) {
				tableBarKinds.set(bar.item, kind);
				tableBarNames.set(bar.item, String(node.item.name || ''));
			}
		}
		for (const bar of bars.filter((child) => !atBottom(child))) {
			box.append(previewNode(bar));
		}
		const columns = children.filter((child) => !isBar(child.item.type));
		const head = element('div', 'pv-table-head');
		for (const column of columns) {
			head.append(tableColumnHead(column));
		}
		box.append(head);
		for (let i = 0; i < 3; i += 1) {
			const row = element('div', 'pv-table-row');
			if (columns.length === 0) {
				row.append(element('div', 'pv-table-cell', ' '));
			}
			for (const column of columns) {
				row.append(tableColumnBody(column));
			}
			box.append(row);
		}
		for (const bar of bars.filter(atBottom)) {
			box.append(previewNode(bar));
		}
		return box;
	}

	/**
	 * Где платформа рисует служебную часть таблицы: в командной панели, сверху, снизу или нигде.
	 *
	 * Положение задано свойством таблицы. Строка поиска и управление поиском умеют стоять в
	 * командной панели, и «авто» платформа решает именно так. Строку поиска она заводит любой
	 * таблице, а управление поиском - только динамическому списку: у табличной части его на снимке
	 * нет. Состояние просмотра значения «в панели» не имеет и при «авто» не рисуется: его не видно
	 * ни на одном снимке. Командной панели это не касается, у неё своё свойство.
	 */
	function additionPlace(table, type) {
		const property = ADDITION_LOCATIONS[type];
		if (!property) {
			return 'top';
		}
		const value = effective(table, property, written(table, property));
		if (value === 'None') {
			return '';
		}
		if (value === 'CommandBar') {
			return 'bar';
		}
		if (value === undefined || value === 'Auto') {
			if (!IN_COMMAND_BAR_ADDITIONS.has(type)) {
				return '';
			}
			return DYNAMIC_LIST_ADDITIONS.has(type) && !isDynamicListPath(table.dataPath) ? '' : 'bar';
		}
		return value === 'Bottom' ? 'bottom' : 'top';
	}

	/**
	 * Данные таблицы - сам динамический список: поиск и отборы платформа заводит ему сама.
	 *
	 * Путь внутрь списка сюда не годится: по нему идут таблицы настроек списка, а не он сам.
	 */
	function isDynamicListPath(dataPath) {
		const types = dataTypes.get(String(dataPath || '')) || [];
		return types.some((type) => type.indexOf('DynamicList') >= 0);
	}

	/**
	 * Шапка колонки таблицы.
	 *
	 * Группу колонок платформа раскладывает по её свойству группировки: вертикальная держит колонки
	 * ярусами внутри одной колонки таблицы, горизонтальная разводит их соседними колонками под общим
	 * заголовком, «в ячейке» ставит их рядом в одной ячейке.
	 */
	function tableColumnHead(node) {
		const item = node.item;
		const columns = columnGroupChildren(node);
		if (columns.length === 0) {
			return tableHeadCell(node, columnTitle(item));
		}
		if (columnGrouping(item) === 'InCell') {
			return tableHeadCell(node, inCellTitle(columns), 'is-incell-head');
		}
		const box = columnGroupBox(item);
		if (columnGrouping(item) !== 'Horizontal') {
			for (const column of columns) {
				box.append(tableColumnHead(column));
			}
			return box;
		}
		// Полосы с общим заголовком над горизонтальной группой платформа не рисует: её колонки
		// просто стоят соседними, а собственный заголовок группы в шапку не попадает.
		const row = element('div', 'pv-table-colgroup-row');
		for (const column of columns) {
			row.append(tableColumnHead(column));
		}
		box.append(row);
		return box;
	}

	/** Пустая ячейка строки: повторяет укладку шапки, чтобы колонки стояли в общих границах. */
	function tableColumnBody(node) {
		const columns = columnGroupChildren(node);
		if (columns.length === 0) {
			return columnWidth(node.item, element('div', 'pv-table-cell', ' '));
		}
		// «В ячейке» шапка занимает одну ячейку, поэтому и строка под ней должна быть одной ячейкой.
		if (columnGrouping(node.item) === 'InCell') {
			return element('div', 'pv-table-cell', ' ');
		}
		const box = columnGroupBox(node.item);
		const host = columnGrouping(node.item) === 'Horizontal' ? element('div', 'pv-table-colgroup-row') : box;
		for (const column of columns) {
			host.append(tableColumnBody(column));
		}
		if (host !== box) {
			box.append(host);
		}
		return box;
	}

	/**
	 * Заголовок колонки, собранной группировкой «в ячейке».
	 *
	 * Собственный заголовок группы платформа в шапку не выносит: она перечисляет через запятую
	 * заголовки колонок, которые свела в одну ячейку.
	 */
	function inCellTitle(columns) {
		const titles = [];
		for (const column of columns) {
			const title = columnGroupChildren(column).length > 0
				? inCellTitle(columnGroupChildren(column))
				: columnTitle(column.item);
			if (title) {
				titles.push(title);
			}
		}
		return titles.join(', ');
	}

	/**
	 * Подпись колонки таблицы.
	 *
	 * Со снятым расположением заголовка платформа шапку колонки не подписывает: служебная колонка
	 * отступа стоит с пустой шапкой, хотя заголовок у элемента записан.
	 */
	function columnTitle(item) {
		return titleSide(item) === 'none' ? '' : fieldLabel(item);
	}

	function columnGroupChildren(node) {
		if (node.item.type !== 'ColumnGroup') {
			return [];
		}
		return visibleNodes(node.children).filter((child) => !isBar(child.item.type));
	}

	function columnGroupBox(item) {
		return element('div', 'pv-table-colgroup' + (columnGrouping(item) === 'InCell' ? ' is-incell' : ''));
	}

	function columnGrouping(item) {
		return effective(item, 'Group', written(item, 'Group'));
	}

	/**
	 * Ширина колонки в знаках.
	 *
	 * Колонку с записанной шириной платформа держит ровно такой, а не делит на неё ширину таблицы:
	 * колонки шире таблицы уводят её в горизонтальную прокрутку.
	 */
	function columnWidth(item, cell) {
		if (item.width) {
			// Колонке в один знак платформа отводит ровно знак: у поля такой нижней границы нет.
			const px = Math.max(8, Number(item.width) * 8) + 'px';
			cell.style.flex = 'none';
			cell.style.width = px;
			cell.style.minWidth = px;
		}
		return cell;
	}

	function tableHeadCell(node, text, extra) {
		const cell = columnWidth(node.item, element('div', 'pv-table-cell' + (extra ? ' ' + extra : ''), text));
		cell.addEventListener('click', (event) => {
			event.stopPropagation();
			select(node.key);
		});
		cell.addEventListener('contextmenu', (event) => showContextMenu(event, node));
		if (state.selected === node.key) {
			cell.classList.add('pv-selected');
		}
		return cell;
	}

	function isCommandBar(type) {
		return type === 'CommandBar' || type === 'AutoCommandBar';
	}

	function isBar(type) {
		return isCommandBar(type) || type === 'SearchStringAddition'
			|| type === 'SearchControlAddition' || type === 'ViewStatusAddition' || type === 'ContextMenu';
	}

	// Данные формы

	function collectPlacedFormCommands(items, out) {
		for (const item of items || []) {
			const cmdName = (item.properties && item.properties.CommandName) || '';
			if (cmdName.startsWith('Form.Command.')) {
				out.add(cmdName.slice('Form.Command.'.length));
			}
			if (item.items && item.items.length > 0) {
				collectPlacedFormCommands(item.items, out);
			}
		}
	}

	function collectTableOwners(items, out) {
		for (const item of items || []) {
			if (item.type === 'Table' && item.name) {
				const dataPath = item.dataPath || (item.properties && item.properties.DataPath) || '';
				const kind = tableKinds[dataPath] || 'ValueTable';
				out.push({ name: item.name, dataPath, kind });
			}
			if (item.items && item.items.length > 0) {
				collectTableOwners(item.items, out);
			}
		}
	}

	function normalizeTypeToken(raw) {
		return String(raw || '').trim().replace(/^(?:v8:|cfg:)/, '');
	}

	function isTableAttrType(raw) {
		const t = normalizeTypeToken(raw);
		return t === 'ValueTable' || t === 'ValueTree';
	}

	function syncDataToolbar() {
		const toolbar = document.getElementById('dataToolbar');
		const subtabs = document.getElementById('commandSubtabs');
		const addAttrBtn = document.getElementById('addAttrBtn');
		const addColBtn = document.getElementById('addAttrColBtn');
		const moveAttrUpBtn = document.getElementById('moveAttrUpBtn');
		const moveAttrDownBtn = document.getElementById('moveAttrDownBtn');
		const delBtn = document.getElementById('delAttrBtn');
		const addCmdBtn = document.getElementById('addCmdBtn');
		const moveCmdUpBtn = document.getElementById('moveCmdUpBtn');
		const moveCmdDownBtn = document.getElementById('moveCmdDownBtn');
		const delCmdBtn = document.getElementById('delCmdBtn');
		const addParamBtn = document.getElementById('addParamBtn');
		const delParamBtn = document.getElementById('delParamBtn');
		if (subtabs) {
			subtabs.classList.toggle('hidden', state.dataTab !== 'commands');
		}
		if (!toolbar) {
			return;
		}
		const showAttrBtns = state.dataTab === 'attributes' && canEditAttributes;
		const showCmdBtns = state.dataTab === 'commands' && state.commandSubtab === 'form' && canEditAttributes;
		const showParamBtns = state.dataTab === 'parameters' && canEditAttributes;
		toolbar.classList.remove('hidden');
		if (addAttrBtn) { addAttrBtn.classList.toggle('hidden', !showAttrBtns); }
		if (addColBtn) {
			addColBtn.classList.toggle('hidden', !showAttrBtns);
			const sel = state.selectedFormAttr;
			const colSel = state.selectedFormCol;
			const supportsCols = Boolean((sel && isTableAttrType(sel.type)) || (colSel && colSel.parentAttrName));
			addColBtn.disabled = !supportsCols;
		}
		if (moveAttrUpBtn || moveAttrDownBtn) {
			let canMoveUp = false;
			let canMoveDown = false;
			if (showAttrBtns) {
				const attrs = content.attributes || [];
				if (state.selectedFormCol) {
					const parent = attrs.find((a) => a.name === state.selectedFormCol.parentAttrName);
					const cols = (parent && parent.columns) || [];
					const cIdx = cols.findIndex((c) => c.name === state.selectedFormCol.name);
					canMoveUp = cIdx > 0;
					canMoveDown = cIdx >= 0 && cIdx + 1 < cols.length;
				} else if (state.selectedFormAttr) {
					const aIdx = attrs.findIndex((a) => a.name === state.selectedFormAttr.name);
					canMoveUp = aIdx > 0;
					canMoveDown = aIdx >= 0 && aIdx + 1 < attrs.length;
				}
			}
			if (moveAttrUpBtn) {
				moveAttrUpBtn.classList.toggle('hidden', !showAttrBtns);
				moveAttrUpBtn.disabled = !canMoveUp;
			}
			if (moveAttrDownBtn) {
				moveAttrDownBtn.classList.toggle('hidden', !showAttrBtns);
				moveAttrDownBtn.disabled = !canMoveDown;
			}
		}
		if (delBtn) {
			delBtn.classList.toggle('hidden', !showAttrBtns);
			const sel = state.selectedFormAttr;
			const colSel = state.selectedFormCol;
			delBtn.disabled = !(Boolean(sel && !sel.main) || Boolean(colSel));
		}
		if (addCmdBtn) { addCmdBtn.classList.toggle('hidden', !showCmdBtns); }
		if (moveCmdUpBtn || moveCmdDownBtn) {
			const cmds = content.commands || [];
			const cmdIdx = state.selectedCommand ? cmds.findIndex((c) => c.name === state.selectedCommand) : -1;
			if (moveCmdUpBtn) {
				moveCmdUpBtn.classList.toggle('hidden', !showCmdBtns);
				moveCmdUpBtn.disabled = !(showCmdBtns && cmdIdx > 0);
			}
			if (moveCmdDownBtn) {
				moveCmdDownBtn.classList.toggle('hidden', !showCmdBtns);
				moveCmdDownBtn.disabled = !(showCmdBtns && cmdIdx >= 0 && cmdIdx + 1 < cmds.length);
			}
		}
		if (delCmdBtn) {
			delCmdBtn.classList.toggle('hidden', !showCmdBtns);
			delCmdBtn.disabled = !state.selectedCommand;
		}
		if (addParamBtn) { addParamBtn.classList.toggle('hidden', !showParamBtns); }
		if (delParamBtn) {
			delParamBtn.classList.toggle('hidden', !showParamBtns);
			delParamBtn.disabled = !state.selectedParam;
		}
	}

	function resolveGlobalCommandDataPath(gc) {
		if (!gc || !Array.isArray(gc.parameterTypes) || gc.parameterTypes.length === 0) {
			return '';
		}
		const mainAttr = (content.attributes || []).find((a) => a.main);
		return mainAttr && mainAttr.name ? mainAttr.name : '';
	}

	function renderData() {
		syncDataToolbar();
		const host = document.getElementById('dataBody');
		host.textContent = '';
		const list = element('div', 'data-list');
		const query = (state.dataSearch || '').trim().toLowerCase();

		if (state.dataTab === 'attributes') {
			const attributes = content.attributes || [];
			if (attributes.length === 0) {
				host.append(element('div', 'empty-note', 'Реквизитов нет'));
				return;
			}
			list.append(dataHead('Реквизит', 'Тип'));
			const appendOwnerNode = (node, depth, keyPrefix) => {
				const nodeKey = keyPrefix + '.' + node.name;
				const cachedByType = node.refType ? (refChildrenCache.get(node.refType) || []) : [];
				const resolvedChildren = Array.isArray(node.children) && node.children.length > 0
					? node.children
					: cachedByType;
				const hasChildren = resolvedChildren.length > 0;
				const canExpand = hasChildren || Boolean(node.expandable && node.refType);
				const isExpanded = state.expandedOwnerNodes.has(nodeKey);
				const isLoading = state.loadingAttrKeys.has(nodeKey);
				const indentClass = depth > 1 ? ' is-nested' : ' is-column';
				const row = element('div', 'data-row is-clickable' + indentClass + (state.selectedAttr === nodeKey ? ' is-selected' : ''));
				if (depth > 2) {
					row.style.paddingLeft = (12 + depth * 12) + 'px';
				}
				if (canExpand) {
					const toggle = element('button', 'data-tree-toggle', isExpanded ? '▾' : '▸');
					toggle.type = 'button';
					toggle.addEventListener('click', (ev) => {
						ev.stopPropagation();
						if (isExpanded) {
							state.expandedOwnerNodes.delete(nodeKey);
							renderData();
							return;
						}
						state.expandedOwnerNodes.add(nodeKey);
						if (!hasChildren && node.refType && !state.loadingAttrKeys.has(nodeKey)) {
							state.loadingAttrKeys.add(nodeKey);
							vscode.postMessage({ type: 'expandAttributeType', nodeKey: nodeKey, refType: node.refType });
						}
						renderData();
					});
					row.append(toggle);
				} else {
					row.append(icon('type'));
				}
				const displayName = node.displayName || node.name;
				row.append(element('span', 'data-name', displayName));
				const formattedType = node.type ? formatDisplayType(node.type) : '';
				const typeLabelText = formattedType || (node.kind === 'standard' ? 'Стандартный реквизит' : '');
				row.append(element('span', 'data-note', isLoading ? 'Загрузка...' : typeLabelText));
				if (canEditAttributes) {
					row.draggable = true;
					row.addEventListener('dragstart', (ev) => {
						const pathStr = nodeKey.replace(/^attr\./, '');
						const rawTypes = (node.type && Array.isArray(node.type.types))
							? node.type.types
							: (node.kind === 'tabularSection' ? ['TabularSection'] : []);
						draggingDataAttr = {
							attrName: node.name || displayName,
							dataPath: pathStr,
							attrTypes: rawTypes,
							isTabular: node.kind === 'tabularSection',
						};
						if (ev.dataTransfer) {
							ev.dataTransfer.effectAllowed = 'copy';
							ev.dataTransfer.setData('text/plain', pathStr);
						}
					});
					row.addEventListener('dragend', () => { draggingDataAttr = null; });
				}
				row.addEventListener('click', () => {
					lastSelectionScope = 'data';
					state.selectedAttr = nodeKey;
					state.selectedFormAttr = null;
					state.selectedFormCol = null;
					renderData();
					vscode.postMessage({
						type: 'selectDataAttribute',
						attribute: { name: displayName, title: node.synonym || displayName, type: typeLabelText, kind: node.kind },
					});
				});
				list.append(row);
				if (hasChildren && isExpanded) {
					for (const child of resolvedChildren) {
						appendOwnerNode(child, depth + 1, nodeKey);
					}
				}
			};

			for (const attribute of attributes) {
				const attrName = attribute.name || '';
				if (query && !attrName.toLowerCase().includes(query) && !typeText(attribute.type).toLowerCase().includes(query)) {
					continue;
				}
				if (!cfeMatchesFilter(attribute.cfeState)) {
					continue;
				}
				const ownerChildren = ownerAttributeTree[attrName] || [];
				const hasChildren = ownerChildren.length > 0 || (attribute.columns && attribute.columns.length > 0);
				const attrKey = 'attr.' + attrName;
				const collapsed = state.collapsedAttrs.has(attrKey);
				const row = element('div', 'data-row is-clickable' + (state.selectedAttr === attrKey ? ' is-selected' : ''));
				if (hasChildren) {
					const toggle = element('button', 'data-tree-toggle', collapsed ? '▸' : '▾');
					toggle.type = 'button';
					toggle.addEventListener('click', (ev) => {
						ev.stopPropagation();
						if (collapsed) { state.collapsedAttrs.delete(attrKey); } else { state.collapsedAttrs.add(attrKey); }
						renderData();
					});
					row.append(toggle);
				} else {
					row.append(icon('type'));
				}
				row.append(element('span', 'data-name', attrName));
				appendCfeBadge(row, attribute.cfeState);
				if (Array.isArray(attribute.warnings) && attribute.warnings.length > 0) {
					const warnBadge = element('span', 'data-warn-badge', '⚠');
					warnBadge.title = attribute.warnings.map((w) => w.message).join('\n');
					row.append(warnBadge);
				}
				const noteText = [typeText(attribute.type), attribute.main ? 'основной' : ''].filter(Boolean).join(', ');
				row.append(element('span', 'data-note', noteText));
				if (canEditAttributes && content.isExtensionForm && attrName && !attribute.main) {
					if (attribute.cfeState === 'adopted-modified') {
						const act = element('span', 'cfe-inline-actions');
						const rstBtn = element('button', 'cfe-action-btn', 'Сбросить');
						rstBtn.type = 'button';
						rstBtn.addEventListener('click', (ev) => {
							ev.stopPropagation();
							vscode.postMessage({ type: 'cfeResetEntity', entityKind: 'attribute', name: attrName });
						});
						act.append(rstBtn);
						row.append(act);
					}
				}
				if (canEditAttributes && attrName) {
					row.draggable = true;
					row.addEventListener('dragstart', (ev) => {
						const rawTypes = (attribute.type && Array.isArray(attribute.type.types)) ? attribute.type.types : [];
						const firstTok = normalizeTypeToken(rawTypes[0] || '');
						const isTab = firstTok === 'ValueTable' || firstTok === 'ValueTree' || firstTok === 'DynamicList';
						draggingDataAttr = { attrName: attrName, dataPath: attrName, attrTypes: rawTypes, isTabular: isTab };
						if (ev.dataTransfer) {
							ev.dataTransfer.effectAllowed = 'copy';
							ev.dataTransfer.setData('text/plain', attrName);
						}
					});
					row.addEventListener('dragend', () => { draggingDataAttr = null; });
				}
				row.addEventListener('click', () => {
					lastSelectionScope = 'data';
					state.selectedAttr = attrKey;
					state.selectedFormCol = null;
					state.selectedFormAttr = {
						name: attrName,
						type: normalizeTypeToken((attribute.type && attribute.type.types && attribute.type.types[0]) || ''),
						main: Boolean(attribute.main),
					};
					renderData();
					vscode.postMessage({
						type: 'selectDataAttribute',
						attribute: {
							name: attrName,
							title: attribute.title || attrName,
							type: typeText(attribute.type),
							main: Boolean(attribute.main),
							isFormAttribute: true,
						},
					});
				});
				list.append(row);
				if (!collapsed) {
					for (const child of ownerChildren) {
						appendOwnerNode(child, 1, attrKey);
					}
					for (const column of attribute.columns || []) {
						const colKey = attrKey + '.col.' + column.name;
						const colRow = dataRow(column.name, typeText(column.type), '', 'type');
						colRow.classList.add('is-column', 'is-clickable');
						if (canEditAttributes && column.name) {
							colRow.draggable = true;
							colRow.addEventListener('dragstart', (ev) => {
								const rawTypes = (column.type && Array.isArray(column.type.types)) ? column.type.types : [];
								const pathStr = attrName + '.' + column.name;
								draggingDataAttr = { attrName: column.name, dataPath: pathStr, attrTypes: rawTypes };
								if (ev.dataTransfer) {
									ev.dataTransfer.effectAllowed = 'copy';
									ev.dataTransfer.setData('text/plain', pathStr);
								}
							});
							colRow.addEventListener('dragend', () => { draggingDataAttr = null; });
						}
						if (state.selectedAttr === colKey) {
							colRow.classList.add('is-selected');
						}
						colRow.addEventListener('click', () => {
							lastSelectionScope = 'data';
							state.selectedAttr = colKey;
							state.selectedFormAttr = null;
							state.selectedFormCol = { parentAttrName: attrName, name: column.name };
							renderData();
							vscode.postMessage({
								type: 'selectDataAttribute',
								attribute: {
									name: column.name,
									title: column.title || column.name,
									type: typeText(column.type),
									isFormColumn: true,
									parentAttrName: attrName,
								},
							});
						});
						list.append(colRow);
					}
				}
			}
			if (content.isExtensionForm && state.cfeShowBaseItems && !state.cfeFilterModifiedOnly && content.cfeDiff && Array.isArray(content.cfeDiff.baseOnlyAttributes)) {
				for (const ba of content.cfeDiff.baseOnlyAttributes) {
					if (query && !(ba.name || '').toLowerCase().includes(query)) { continue; }
					const bRow = element('div', 'data-row is-cfe-base-unadopted');
					bRow.append(icon('type'));
					bRow.append(element('span', 'data-name', ba.name));
					appendCfeBadge(bRow, 'base-unadopted');
					bRow.append(element('span', 'data-note', typeText({ types: ba.types || [] })));
					if (canEditAttributes) {
						const act = element('span', 'cfe-inline-actions');
						const btn = element('button', 'cfe-action-btn', 'Заимствовать');
						btn.type = 'button';
						btn.addEventListener('click', (ev) => {
							ev.stopPropagation();
							vscode.postMessage({ type: 'cfeBorrowEntity', entityKind: 'attribute', name: ba.name });
						});
						act.append(btn);
						bRow.append(act);
					}
					list.append(bRow);
				}
			}
		} else if (state.dataTab === 'commands') {
			if (state.commandSubtab === 'form') {
				const commands = (content.commands || []).filter((c) =>
					!query || ((c.name || '') + ' ' + (c.title || '') + ' ' + (c.action || '')).toLowerCase().includes(query)
				);
				const baseOnlyCommands = (content.isExtensionForm && state.cfeShowBaseItems && !state.cfeFilterModifiedOnly && content.cfeDiff && Array.isArray(content.cfeDiff.baseOnlyCommands))
					? content.cfeDiff.baseOnlyCommands.filter((bc) => !query || (bc.name || '').toLowerCase().includes(query))
					: [];
				if (commands.length === 0 && baseOnlyCommands.length === 0) {
					host.append(element('div', 'empty-note', 'Команд формы нет'));
					return;
				}
				const placed = new Set();
				collectPlacedFormCommands(content.items || [], placed);
				list.append(dataHead('Команда', 'Действие'));
				for (const command of commands) {
					if (!cfeMatchesFilter(command.cfeState)) {
						continue;
					}
					const cmdName = command.name || '';
					const row = element('div', 'data-row is-clickable' + (state.selectedCommand === cmdName ? ' is-selected' : ''));
					row.append(icon('button'));
					row.append(element('span', 'data-name', command.title && command.title !== cmdName ? `${cmdName} (${command.title})` : cmdName));
					appendCfeBadge(row, command.cfeState);
					const action = element('span', 'data-note');
					if (command.action) {
						action.append(handlerLink(command.action));
					}
					if (placed.has(cmdName)) {
						action.append(element('span', 'cmd-placed-badge', '✓ на форме'));
					}
					row.append(action);
					if (canEditAttributes && cmdName) {
						row.draggable = true;
						row.addEventListener('dragstart', (ev) => {
							draggingCommand = {
								commandName: 'Form.Command.' + cmdName,
								title: command.title || cmdName,
								dataPath: '',
							};
							if (ev.dataTransfer) {
								ev.dataTransfer.effectAllowed = 'copy';
								ev.dataTransfer.setData('text/plain', 'Form.Command.' + cmdName);
							}
						});
						row.addEventListener('dragend', () => { draggingCommand = null; });
					}
					row.addEventListener('click', () => {
						lastSelectionScope = 'data';
						state.selectedCommand = cmdName;
						renderData();
						vscode.postMessage({ type: 'selectFormCommand', commandName: cmdName });
					});
					list.append(row);
				}
				if (content.isExtensionForm && state.cfeShowBaseItems && !state.cfeFilterModifiedOnly && content.cfeDiff && Array.isArray(content.cfeDiff.baseOnlyCommands)) {
					for (const bc of content.cfeDiff.baseOnlyCommands) {
						if (query && !(bc.name || '').toLowerCase().includes(query)) { continue; }
						const bRow = element('div', 'data-row is-cfe-base-unadopted');
						bRow.append(icon('button'));
						bRow.append(element('span', 'data-name', bc.title ? `${bc.name} (${bc.title})` : bc.name));
						appendCfeBadge(bRow, 'base-unadopted');
						bRow.append(element('span', 'data-note', bc.action || ''));
						if (canEditAttributes) {
							const act = element('span', 'cfe-inline-actions');
							const btn = element('button', 'cfe-action-btn', 'Заимствовать');
							btn.type = 'button';
							btn.addEventListener('click', (ev) => {
								ev.stopPropagation();
								vscode.postMessage({ type: 'cfeBorrowEntity', entityKind: 'command', name: bc.name });
							});
							act.append(btn);
							bRow.append(act);
						}
						list.append(bRow);
					}
				}
			} else if (state.commandSubtab === 'standard') {
				const excludedSet = new Set(content.excludedCommands || []);
				const placedFormStd = new Set();
				const placedTableStd = new Map();
				const collectPlacedStd = (items) => {
					for (const it of items || []) {
						const cn = (it.properties && it.properties.CommandName) || '';
						if (cn.startsWith('Form.StandardCommand.')) {
							placedFormStd.add(cn.slice('Form.StandardCommand.'.length));
						} else if (cn.startsWith('StandardCommand.')) {
							placedFormStd.add(cn.slice('StandardCommand.'.length));
						} else if (cn.startsWith('Form.Item.') && cn.includes('.StandardCommand.')) {
							const at = cn.indexOf('.StandardCommand.');
							const tblName = cn.slice('Form.Item.'.length, at);
							if (!placedTableStd.has(tblName)) { placedTableStd.set(tblName, new Set()); }
							placedTableStd.get(tblName).add(cn.slice(at + '.StandardCommand.'.length));
						}
						if (it.items && it.items.length > 0) { collectPlacedStd(it.items); }
					}
				};
				collectPlacedStd(content.items || []);
				const formStdList = allStandardCommands.length > 0 ? allStandardCommands : autoCommandBar;
				const owners = [{ name: 'Форма', commands: formStdList, prefix: 'Form.StandardCommand.', label: 'Форма', isForm: true }];
				const tables = [];
				collectTableOwners(content.items || [], tables);
				for (const tbl of tables) {
					const barCmds = tableCommandBar[tbl.kind] || [];
					if (barCmds.length > 0) {
						owners.push({ name: tbl.name, commands: barCmds, prefix: `Form.Item.${tbl.name}.StandardCommand.`, label: tbl.name, isForm: false });
					}
				}
				list.append(dataHead('Стандартная команда', 'Состояние'));
				for (const owner of owners) {
					const filteredCmds = owner.commands.filter((c) => {
						const lbl = (c.command && commandTitles[owner.prefix + c.command]) || (c.command && commandTitles[c.command]) || c.label || c.command || '';
						return !query || lbl.toLowerCase().includes(query) || (c.command || '').toLowerCase().includes(query);
					});
					if (filteredCmds.length === 0) { continue; }
					const ownerKey = 'std.' + owner.name;
					const collapsed = state.collapsedCmdNodes.has(ownerKey);
					const ownerRow = element('div', 'data-row is-clickable');
					const toggle = element('button', 'data-tree-toggle', collapsed ? '▸' : '▾');
					toggle.type = 'button';
					toggle.addEventListener('click', (ev) => {
						ev.stopPropagation();
						if (collapsed) { state.collapsedCmdNodes.delete(ownerKey); } else { state.collapsedCmdNodes.add(ownerKey); }
						renderData();
					});
					ownerRow.append(toggle);
					ownerRow.append(element('span', 'data-name', owner.label));
					ownerRow.append(element('span', 'data-note', String(filteredCmds.length)));
					ownerRow.addEventListener('click', () => toggle.click());
					list.append(ownerRow);
					if (!collapsed) {
						for (const cmd of filteredCmds) {
							const shortName = cmd.command || '';
							const fullRef = owner.prefix + shortName;
							const isExcluded = excludedSet.has(fullRef);
							const lbl = (shortName && (commandTitles[fullRef] || commandTitles[tableCommandKey(fullRef)] || commandTitles[shortName])) || cmd.label || shortName;
							const isOnForm = Boolean(cmd.onForm)
								|| (owner.isForm ? placedFormStd.has(shortName) : Boolean(placedTableStd.get(owner.name) && placedTableStd.get(owner.name).has(shortName)));
							const row = element('div', 'data-row is-column is-clickable' + (state.selectedStdCmd === fullRef ? ' is-selected' : ''));
							if (canEditAttributes && shortName) {
								const chk = document.createElement('input');
								chk.type = 'checkbox';
								chk.className = 'data-row-check';
								chk.checked = !isExcluded;
								chk.title = 'Включена в состав команд (ExcludedCommands)';
								chk.addEventListener('click', (ev) => ev.stopPropagation());
								chk.addEventListener('change', () => {
									vscode.postMessage({
										type: 'toggleStandardCommand',
										command: { command: fullRef },
										excluded: !chk.checked,
									});
								});
								row.append(chk);
							}
							row.append(commandIcon(shortName));
							row.append(element('span', 'data-name', lbl));
							const noteSpan = element('span', 'data-note', isExcluded ? 'исключена' : 'включена');
							if (isOnForm) {
								noteSpan.append(element('span', 'cmd-placed-badge', '✓ на форме'));
							}
							row.append(noteSpan);
							if (canEditAttributes && shortName) {
								row.draggable = true;
								row.addEventListener('dragstart', (ev) => {
									draggingCommand = {
										commandName: fullRef,
										title: lbl,
										dataPath: '',
									};
									if (ev.dataTransfer) {
										ev.dataTransfer.effectAllowed = 'copy';
										ev.dataTransfer.setData('text/plain', fullRef);
									}
								});
								row.addEventListener('dragend', () => { draggingCommand = null; });
							}
							row.addEventListener('click', () => {
								lastSelectionScope = 'data';
								state.selectedStdCmd = fullRef;
								renderData();
								vscode.postMessage({
									type: 'selectStandardCommand',
									command: {
										command: fullRef,
										label: lbl,
										defaultButton: Boolean(cmd.defaultButton),
										source: owner.label,
										excluded: isExcluded,
									},
								});
							});
							list.append(row);
						}
					}
				}
			} else if (!globalCommandsLoaded) {
				if (!globalCommandsRequested) {
					globalCommandsRequested = true;
					vscode.postMessage({ type: 'requestGlobalCommands' });
				}
				list.append(element('div', 'empty-note', 'Загрузка глобальных команд...'));
			} else {
				// Глобальные команды: Независимые (по подсистемам) и Параметризуемые (Объект, Элементы)
				const renderGlobalCmd = (gc) => {
					const row = element('div', 'data-row is-nested is-clickable' + (state.selectedGlobalCmd === gc.id ? ' is-selected' : ''));
					row.append(icon('button'));
					row.append(element('span', 'data-name', gc.title || gc.name));
					row.append(element('span', 'data-note', gc.ownerLabel || gc.group));
					if (canEditAttributes && gc.id) {
						row.draggable = true;
						row.addEventListener('dragstart', (ev) => {
							draggingCommand = {
								commandName: gc.id,
								title: gc.title || gc.name,
								dataPath: resolveGlobalCommandDataPath(gc),
							};
							if (ev.dataTransfer) {
								ev.dataTransfer.effectAllowed = 'copy';
								ev.dataTransfer.setData('text/plain', gc.id);
							}
						});
						row.addEventListener('dragend', () => { draggingCommand = null; });
					}
					row.addEventListener('click', () => {
						lastSelectionScope = 'data';
						state.selectedGlobalCmd = gc.id;
						renderData();
						vscode.postMessage({ type: 'selectGlobalCommand', globalCommand: gc });
					});
					list.append(row);
				};

				list.append(element('div', 'data-section-row', 'Независимые'));
				const subs = globalCommands.independentSubsystems || [];
				if (subs.length === 0) {
					list.append(element('div', 'empty-note', 'Независимых команд не найдено'));
				} else {
					for (const sub of subs) {
						const filtered = (sub.commands || []).filter((c) => !query || (c.title + ' ' + c.name).toLowerCase().includes(query));
						if (filtered.length === 0) { continue; }
						const subKey = 'gsub.' + sub.name;
						const collapsed = state.collapsedCmdNodes.has(subKey);
						const sRow = element('div', 'data-row is-column is-clickable');
						const toggle = element('button', 'data-tree-toggle', collapsed ? '▸' : '▾');
						toggle.type = 'button';
						toggle.addEventListener('click', (ev) => {
							ev.stopPropagation();
							if (collapsed) { state.collapsedCmdNodes.delete(subKey); } else { state.collapsedCmdNodes.add(subKey); }
							renderData();
						});
						sRow.append(toggle);
						sRow.append(element('span', 'data-name', sub.title || sub.name));
						sRow.append(element('span', 'data-note', String(filtered.length)));
						sRow.addEventListener('click', () => toggle.click());
						list.append(sRow);
						if (!collapsed) {
							for (const gc of filtered) { renderGlobalCmd(gc); }
						}
					}
				}

				list.append(element('div', 'data-section-row', 'Параметризуемые'));
				const paramGroups = [
					{ key: 'gparam.obj', label: 'Объект', items: globalCommands.parameterizedObject || [] },
					{ key: 'gparam.items', label: 'Элементы', items: globalCommands.parameterizedItems || [] },
				];
				for (const pg of paramGroups) {
					const filtered = pg.items.filter((c) => !query || (c.title + ' ' + c.name).toLowerCase().includes(query));
					const collapsed = state.collapsedCmdNodes.has(pg.key);
					const pRow = element('div', 'data-row is-column is-clickable');
					const toggle = element('button', 'data-tree-toggle', filtered.length > 0 ? (collapsed ? '▸' : '▾') : '');
					toggle.type = 'button';
					if (filtered.length > 0) {
						toggle.addEventListener('click', (ev) => {
							ev.stopPropagation();
							if (collapsed) { state.collapsedCmdNodes.delete(pg.key); } else { state.collapsedCmdNodes.add(pg.key); }
							renderData();
						});
					}
					pRow.append(toggle);
					pRow.append(element('span', 'data-name', pg.label));
					pRow.append(element('span', 'data-note', String(filtered.length)));
					pRow.addEventListener('click', () => { if (filtered.length > 0) { toggle.click(); } });
					list.append(pRow);
					if (filtered.length > 0 && !collapsed) {
						for (const gc of filtered) { renderGlobalCmd(gc); }
					}
				}
			}
		} else if (state.dataTab === 'parameters') {
			const parameters = (content.parameters || []).filter((p) => !query || (p.name || '').toLowerCase().includes(query));
			const baseOnlyParameters = (content.isExtensionForm && state.cfeShowBaseItems && !state.cfeFilterModifiedOnly && content.cfeDiff && Array.isArray(content.cfeDiff.baseOnlyParameters))
				? content.cfeDiff.baseOnlyParameters.filter((bp) => !query || (bp.name || '').toLowerCase().includes(query))
				: [];
			if (parameters.length === 0 && baseOnlyParameters.length === 0) {
				host.append(element('div', 'empty-note', 'Параметров нет'));
				return;
			}
			list.append(dataHead('Параметр', 'Тип'));
			for (const parameter of parameters) {
				if (!cfeMatchesFilter(parameter.cfeState)) {
					continue;
				}
				const pName = parameter.name || '';
				const row = dataRow(pName, typeText(parameter.type), parameter.key ? 'ключевой' : '', 'type');
				appendCfeBadge(row, parameter.cfeState);
				row.classList.add('is-clickable');
				if (state.selectedParam === pName) { row.classList.add('is-selected'); }
				row.addEventListener('click', () => {
					lastSelectionScope = 'data';
					state.selectedParam = pName;
					renderData();
					vscode.postMessage({ type: 'selectFormParameter', parameter: { name: pName } });
				});
				list.append(row);
			}
			if (content.isExtensionForm && state.cfeShowBaseItems && !state.cfeFilterModifiedOnly && content.cfeDiff && Array.isArray(content.cfeDiff.baseOnlyParameters)) {
				for (const bp of content.cfeDiff.baseOnlyParameters) {
					if (query && !(bp.name || '').toLowerCase().includes(query)) { continue; }
					const bRow = element('div', 'data-row is-cfe-base-unadopted');
					bRow.append(icon('type'));
					bRow.append(element('span', 'data-name', bp.name));
					appendCfeBadge(bRow, 'base-unadopted');
					bRow.append(element('span', 'data-note', typeText({ types: bp.types || [] })));
					if (canEditAttributes) {
						const act = element('span', 'cfe-inline-actions');
						const btn = element('button', 'cfe-action-btn', 'Заимствовать');
						btn.type = 'button';
						btn.addEventListener('click', (ev) => {
							ev.stopPropagation();
							vscode.postMessage({ type: 'cfeBorrowEntity', entityKind: 'parameter', name: bp.name });
						});
						act.append(btn);
						bRow.append(act);
					}
					list.append(bRow);
				}
			}
		} else {
			const assignedByEvent = new Map();
			for (const ev of content.events || []) {
				if (ev.name) { assignedByEvent.set(ev.name, ev.handler || ''); }
			}
			const rows = [];
			const seen = new Set();
			for (const spec of formEventsSpec) {
				seen.add(spec.name);
				rows.push({ name: spec.name, label: spec.label, handler: assignedByEvent.get(spec.name) || '' });
			}
			for (const ev of content.events || []) {
				if (ev.name && !seen.has(ev.name)) {
					rows.push({ name: ev.name, label: ev.name, handler: ev.handler || '' });
				}
			}
			const filtered = rows.filter((r) => !query || (r.label + ' ' + r.name + ' ' + r.handler).toLowerCase().includes(query));
			if (filtered.length === 0) {
				host.append(element('div', 'empty-note', 'Событий нет'));
				return;
			}
			list.append(dataHead('Событие', 'Обработчик'));
			for (const evRow of filtered) {
				const row = element('div', 'data-row is-clickable' + (state.selectedEvent === evRow.name ? ' is-selected' : ''));
				row.append(element('span', 'data-name', evRow.label));
				const handler = element('span', 'data-note');
				if (evRow.handler) {
					handler.append(handlerLink(evRow.handler));
				} else {
					handler.textContent = evRow.name;
				}
				row.append(handler);
				row.addEventListener('click', () => {
					lastSelectionScope = 'data';
					state.selectedEvent = evRow.name;
					renderData();
					vscode.postMessage({ type: 'selectFormEvent', eventName: evRow.name });
				});
				list.append(row);
			}
		}
		host.append(list);
	}

	function dataHead(nameTitle, noteTitle) {
		const head = element('div', 'data-head');
		head.append(element('span', 'data-name', nameTitle));
		head.append(element('span', 'data-note', noteTitle));
		return head;
	}

	function dataRow(name, note, extra, shapeKey) {
		const row = element('div', 'data-row');
		if (shapeKey) {
			row.append(icon(shapeKey));
		}
		row.append(element('span', 'data-name', name));
		const noteText = [note, extra].filter(Boolean).join(', ');
		row.append(element('span', 'data-note', noteText));
		return row;
	}

	const TYPE_DISPLAY_MAP = {
		'xs:string': 'Строка',
		'String': 'Строка',
		'xs:decimal': 'Число',
		'Number': 'Число',
		'xs:dateTime': 'Дата',
		'Date': 'Дата',
		'xs:boolean': 'Булево',
		'Boolean': 'Булево',
		'v8:UUID': 'УникальныйИдентификатор',
		'UUID': 'УникальныйИдентификатор',
		'v8:DynamicList': 'ДинамическийСписок',
		'DynamicList': 'ДинамическийСписок',
		'v8:ValueTree': 'ДеревоЗначений',
		'ValueTree': 'ДеревоЗначений',
		'v8:ValueTable': 'ТаблицаЗначений',
		'ValueTable': 'ТаблицаЗначений',
		'v8:ValueListType': 'СписокЗначений',
		'ValueList': 'СписокЗначений',
		'v8:FormattedString': 'ФорматированнаяСтрока',
		'FormattedString': 'ФорматированнаяСтрока',
		'v8:SpreadsheetDocument': 'ТабличныйДокумент',
		'SpreadsheetDocument': 'ТабличныйДокумент',
		'v8:FormattedDocument': 'ФорматированныйДокумент',
		'FormattedDocument': 'ФорматированныйДокумент',
		'v8:TextDocument': 'ТекстовыйДокумент',
		'TextDocument': 'ТекстовыйДокумент',
		'PDFDocument': 'ДокументPDF',
		'Chart': 'Диаграмма',
		'GanttChart': 'ДиаграммаГанта',
		'Dendrogram': 'Дендрограмма',
		'GeographicalSchema': 'ГеографическаяСхема',
		'GraphicalSchema': 'ГрафическаяСхема',
		'Planner': 'Планировщик',
		'v8:BinaryData': 'ДвоичныеДанные',
		'BinaryData': 'ДвоичныеДанные',
		'v8:ValueStorage': 'ХранилищеЗначения',
		'ValueStorage': 'ХранилищеЗначения',
		'v8:Picture': 'Картинка',
		'Picture': 'Картинка',
		'Color': 'Цвет',
		'Font': 'Шрифт',
		'v8:TypeDescription': 'ОписаниеТипов',
		'TypeDescription': 'ОписаниеТипов',
		'StandardPeriod': 'СтандартныйПериод',
		'StandardBeginningDate': 'СтандартнаяДатаНачала',
		'DataCompositionSettingsComposer': 'КомпоновщикНастроекКомпоновкиДанных',
		'ConstantsSet': 'КонстантыНабор',
		'Null': 'Null',
	};

	const REF_DISPLAY_PREFIX = {
		CatalogRef: 'СправочникСсылка',
		DocumentRef: 'ДокументСсылка',
		EnumRef: 'ПеречислениеСсылка',
		ChartOfCharacteristicTypesRef: 'ПланВидовХарактеристикСсылка',
		ChartOfAccountsRef: 'ПланСчетовСсылка',
		ChartOfCalculationTypesRef: 'ПланВидовРасчетаСсылка',
		BusinessProcessRef: 'БизнесПроцессСсылка',
		TaskRef: 'ЗадачаСсылка',
		ExchangePlanRef: 'ПланОбменаСсылка',
		DefinedType: 'ОпределяемыйТип',
		CatalogObject: 'СправочникОбъект',
		DocumentObject: 'ДокументОбъект',
		ChartOfCharacteristicTypesObject: 'ПланВидовХарактеристикОбъект',
		ChartOfAccountsObject: 'ПланСчетовОбъект',
		ChartOfCalculationTypesObject: 'ПланВидовРасчетаОбъект',
		BusinessProcessObject: 'БизнесПроцессОбъект',
		TaskObject: 'ЗадачаОбъект',
		ExchangePlanObject: 'ПланОбменаОбъект',
		InformationRegisterRecordManager: 'РегистрСведенийМенеджерЗаписи',
		InformationRegisterRecordSet: 'РегистрСведенийНаборЗаписей',
		AccumulationRegisterRecordSet: 'РегистрНакопленияНаборЗаписей',
		AccountingRegisterRecordSet: 'РегистрБухгалтерииНаборЗаписей',
		CalculationRegisterRecordSet: 'РегистрРасчетаНаборЗаписей',
		DataProcessorObject: 'ОбработкаОбъект',
		ReportObject: 'ОтчетОбъект',
	};

	function formatDisplayType(raw) {
		const s = String(raw || '').trim();
		if (TYPE_DISPLAY_MAP[s]) {
			return TYPE_DISPLAY_MAP[s];
		}
		const cleaned = s.replace(/^cfg:/, '');
		if (TYPE_DISPLAY_MAP[cleaned]) {
			return TYPE_DISPLAY_MAP[cleaned];
		}
		const dot = cleaned.indexOf('.');
		if (dot > 0) {
			const prefix = cleaned.slice(0, dot);
			const rest = cleaned.slice(dot + 1);
			if (REF_DISPLAY_PREFIX[prefix]) {
				return REF_DISPLAY_PREFIX[prefix] + '.' + rest;
			}
		}
		return cleaned;
	}

	function typeText(type) {
		if (!type || !type.types || type.types.length === 0) {
			return '';
		}
		return type.types.map(formatDisplayType).join(', ');
	}

	function handlerLink(handler) {
		const button = element('button', 'link-button', handler || '');
		button.type = 'button';
		button.addEventListener('click', () => {
			vscode.postMessage({ type: 'openHandler', handler: handler });
		});
		return button;
	}

	// Запуск

	for (const tab of document.querySelectorAll('.pane-tab')) {
		tab.addEventListener('click', () => {
			if (!tab.dataset.tab) { return; }
			state.dataTab = tab.dataset.tab;
			for (const other of document.querySelectorAll('.pane-tab')) {
				other.classList.toggle('is-active', other === tab);
			}
			syncStudioDock(state.dataTab);
			renderData();
		});
	}

	function syncStudioDock(dockName) {
		const layoutEl = document.getElementById('layout');
		if (layoutEl && dockName) {
			layoutEl.dataset.studioDock = dockName;
		}
		for (const btn of document.querySelectorAll('#studioDockRail .studio-rail-btn')) {
			btn.classList.toggle('is-active', btn.dataset.dockTarget === dockName);
		}
	}

	function switchLeftTab(tabName) {
		state.leftTab = tabName;
		const elBtn = document.getElementById('leftTabElements');
		const cmiBtn = document.getElementById('leftTabCmdInterface');
		const elToolbar = document.getElementById('elementsToolbar');
		const elSearch = document.getElementById('formSearchResults');
		const elTree = document.getElementById('elementsTree');
		const cmiPane = document.getElementById('cmdInterfacePane');
		const isCmi = tabName === 'cmdInterface';
		if (elBtn) { elBtn.classList.toggle('is-active', !isCmi); }
		if (cmiBtn) { cmiBtn.classList.toggle('is-active', isCmi); }
		if (elTree) { elTree.classList.toggle('hidden', isCmi); }
		if (cmiPane) { cmiPane.classList.toggle('hidden', !isCmi); }
		if (elToolbar) { elToolbar.classList.toggle('hidden', isCmi || !canEditAttributes); }
		if (elSearch && isCmi) { elSearch.classList.add('hidden'); }
		syncStudioDock(isCmi ? 'cmdInterface' : 'elements');
		if (isCmi) {
			const ciAvail = content && content.commandInterface && Array.isArray(content.commandInterface.availableCommands)
				? content.commandInterface.availableCommands
				: [];
			if (ciAvail.length === 0 && !commandInterfaceAvailableLoaded && !commandInterfaceAvailableRequested) {
				commandInterfaceAvailableRequested = true;
				vscode.postMessage({ type: 'requestCommandInterfaceAvailable' });
			}
			renderCommandInterface();
		}
	}
	const leftTabElementsBtn = document.getElementById('leftTabElements');
	const leftTabCmdInterfaceBtn = document.getElementById('leftTabCmdInterface');
	if (leftTabElementsBtn) {
		leftTabElementsBtn.addEventListener('click', () => switchLeftTab('elements'));
	}
	if (leftTabCmdInterfaceBtn) {
		leftTabCmdInterfaceBtn.addEventListener('click', () => switchLeftTab('cmdInterface'));
	}

	// Левый док Studio UI + spring-loaded переключение при Drag & Drop
	let dockSpringTimer = null;
	for (const railBtn of document.querySelectorAll('#studioDockRail .studio-rail-btn')) {
		const target = railBtn.dataset.dockTarget;
		railBtn.addEventListener('click', () => {
			if (!target) { return; }
			if (target === 'elements' || target === 'cmdInterface') {
				switchLeftTab(target);
			} else {
				state.dataTab = target;
				for (const other of document.querySelectorAll('.pane-tab')) {
					other.classList.toggle('is-active', other.dataset.tab === target);
				}
				syncStudioDock(target);
				renderData();
			}
		});
		if (target === 'elements') {
			railBtn.addEventListener('dragenter', (ev) => {
				if (!draggingDataAttr && !draggingCommand) { return; }
				ev.preventDefault();
				railBtn.classList.add('is-drag-over');
				if (dockSpringTimer) { clearTimeout(dockSpringTimer); }
				dockSpringTimer = setTimeout(() => {
					switchLeftTab('elements');
					railBtn.classList.remove('is-drag-over');
				}, 320);
			});
			railBtn.addEventListener('dragover', (ev) => {
				if (!draggingDataAttr && !draggingCommand) { return; }
				ev.preventDefault();
			});
			railBtn.addEventListener('dragleave', () => {
				railBtn.classList.remove('is-drag-over');
				if (dockSpringTimer) {
					clearTimeout(dockSpringTimer);
					dockSpringTimer = null;
				}
			});
		}
	}

	let syncAutoHostTheme = null;

	function applyAgyUiTheme(uiTheme) {
		const t = uiTheme || data.uiTheme || {};
		const style = t.visualStyle === 'classic' ? 'classic' : 'agy-studio';
		const accent = t.accentTheme === 'amber-1c' ? 'amber-1c' : 'teal-indigo';
		const layoutPreset = t.formLayoutPreset === 'edt-classic' ? 'edt-classic' : 'studio';
		document.body.dataset.agyStyle = style;
		document.body.dataset.agyAccent = accent;
		document.body.dataset.agyLayout = layoutPreset;
		if (t.colorThemeKind) {
			document.body.dataset.agyColorKind = t.colorThemeKind;
		} else {
			delete document.body.dataset.agyColorKind;
		}
		const presetLabel = document.getElementById('layoutPresetLabel');
		if (presetLabel) {
			presetLabel.textContent = layoutPreset === 'studio' ? 'Раскладка: Studio' : 'Раскладка: EDT Классика';
		}
		const presetBtn = document.getElementById('layoutPresetBtn');
		if (presetBtn) {
			presetBtn.classList.toggle('is-active', layoutPreset === 'studio');
		}
		if (typeof syncAutoHostTheme === 'function') {
			syncAutoHostTheme(t.colorThemeKind);
		}
	}

	function renderEngineBadgeAndCounts() {
		const meta = data.engineMeta || { isNative: true, badgeText: '⚡ Native EDT · Без JRE', jreText: 'Не требуется', details: [] };
		const badgeBtn = document.getElementById('engineBadge');
		const popover = document.getElementById('enginePopover');
		if (badgeBtn) {
			badgeBtn.textContent = meta.badgeText || '⚡ Native EDT';
			badgeBtn.classList.toggle('is-native', Boolean(meta.isNative));
			badgeBtn.classList.toggle('is-legacy', !meta.isNative);
		}
		const countItems = (list) => {
			let n = 0;
			for (const it of list || []) {
				n += 1 + countItems(it.items);
			}
			return n;
		};
		const itemsTotal = countItems(content.items);
		const attrsTotal = (content.attributes || []).length;
		const cmdsTotal = (content.commands || []).length;
		const paramsTotal = (content.parameters || []).length;
		const eventsTotal = Object.keys(content.events || {}).length;
		const cmiTotal = (content.commandInterface && Array.isArray(content.commandInterface.items) ? content.commandInterface.items.length : 0);
		const caTotal = (content.conditionalAppearance && Array.isArray(content.conditionalAppearance.items) ? content.conditionalAppearance.items.length : 0);

		const setRailCount = (k, v) => {
			const el = document.querySelector(`[data-rail-count="${k}"]`);
			if (el) { el.textContent = v > 0 ? String(v) : ''; }
		};
		setRailCount('elements', itemsTotal);
		setRailCount('cmdInterface', cmiTotal);
		setRailCount('attributes', attrsTotal);
		setRailCount('commands', cmdsTotal);
		setRailCount('parameters', paramsTotal);
		setRailCount('events', eventsTotal);

		const statusCounts = document.getElementById('statusCounts');
		if (statusCounts) {
			statusCounts.textContent = `Элементов: ${itemsTotal} · Реквизитов: ${attrsTotal} · Команд: ${cmdsTotal} · УО: ${caTotal}`;
		}

		if (popover) {
			popover.textContent = '';
			const title = element('div', 'agy-engine-popover-title');
			title.append(element('span', null, meta.isNative ? 'Нативный движок 1C-AGY Studio' : 'Режим совместимости (Legacy XML)'));
			title.append(element('span', 'agy-pill ' + (meta.isNative ? 'is-accent' : ''), meta.isNative ? 'Без JVM' : 'Стандартный XML'));
			popover.append(title);
			const addRow = (k, v) => {
				const row = element('div', 'agy-engine-popover-row');
				row.append(element('span', 'agy-engine-popover-key', k));
				row.append(element('span', 'agy-engine-popover-val', v));
				popover.append(row);
			};
			addRow('Движок', meta.isNative ? 'Native TypeScript Parser' : 'Нативный TypeScript');
			addRow('Java / JRE', meta.jreText || (meta.isNative ? 'Не требуется' : 'Требуется'));
			addRow('Время чтения', typeof meta.parseMs === 'number' ? (meta.parseMs < 1 ? '<1 мс' : meta.parseMs.toFixed(1) + ' мс') : '—');
			addRow('Узлы формы', `${itemsTotal} эл. / ${attrsTotal} рекв. / ${cmdsTotal} ком.`);
			if (Array.isArray(meta.details) && meta.details.length > 0) {
				const ul = element('ul', 'agy-engine-popover-list');
				for (const d of meta.details) {
					ul.append(element('li', null, String(d)));
				}
				popover.append(ul);
			}
		}
	}

	const engineBadgeBtn = document.getElementById('engineBadge');
	const enginePopoverEl = document.getElementById('enginePopover');
	if (engineBadgeBtn && enginePopoverEl) {
		engineBadgeBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			enginePopoverEl.classList.toggle('hidden');
		});
		document.addEventListener('click', (ev) => {
			if (!enginePopoverEl.classList.contains('hidden') && !enginePopoverEl.contains(ev.target)) {
				enginePopoverEl.classList.add('hidden');
			}
		});
	}

	const layoutPresetBtn = document.getElementById('layoutPresetBtn');
	if (layoutPresetBtn) {
		layoutPresetBtn.addEventListener('click', () => {
			const nextPreset = document.body.dataset.agyLayout === 'edt-classic' ? 'studio' : 'edt-classic';
			applyAgyUiTheme({
				visualStyle: document.body.dataset.agyStyle,
				accentTheme: document.body.dataset.agyAccent,
				formLayoutPreset: nextPreset,
			});
			vscode.postMessage({ type: 'setFormLayoutPreset', preset: nextPreset });
		});
	}

	const statusValidationPill = document.getElementById('statusValidationPill');
	if (statusValidationPill) {
		statusValidationPill.addEventListener('click', () => {
			vscode.postMessage({ type: 'validateForm' });
		});
	}

	const caOpenBtn = document.getElementById('conditionalAppearanceBtn');
	if (caOpenBtn) {
		caOpenBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'openConditionalAppearanceModal', ruleIndex: 0 });
		});
	}

	const cfeFilterModifiedChk = document.getElementById('cfeFilterModifiedOnly');
	const cfeShowBaseChk = document.getElementById('cfeShowBaseItems');
	const cfeOpenBaseBtn = document.getElementById('cfeOpenBaseFormBtn');
	if (cfeFilterModifiedChk) {
		cfeFilterModifiedChk.addEventListener('change', () => {
			state.cfeFilterModifiedOnly = cfeFilterModifiedChk.checked;
			renderTree();
			renderData();
		});
	}
	if (cfeShowBaseChk) {
		cfeShowBaseChk.addEventListener('change', () => {
			state.cfeShowBaseItems = cfeShowBaseChk.checked;
			renderTree();
			renderData();
		});
	}
	if (cfeOpenBaseBtn) {
		cfeOpenBaseBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'openBaseForm' });
		});
	}

	// Нижние вкладки: «Форма» - эта вкладка, «Модуль» открывает модуль формы соседней вкладкой редактора.
	document.getElementById('tabModule').addEventListener('click', () => {
		vscode.postMessage({ type: 'openModule' });
	});
	document.getElementById('tabForm').addEventListener('click', () => {
		document.getElementById('tabForm').classList.add('is-active');
		document.getElementById('tabModule').classList.remove('is-active');
	});

	const addFormItemBtn = document.getElementById('addFormItemBtn');
	const moveItemUpBtn = document.getElementById('moveItemUpBtn');
	const moveItemDownBtn = document.getElementById('moveItemDownBtn');
	const delFormItemBtn = document.getElementById('delFormItemBtn');
	const selectedContainerContext = (explicitNode) => {
		const sel = explicitNode || (state.selected && state.selected !== '__form__' ? findNode(tree, state.selected) : null);
		if (!sel || !sel.item || !sel.item.name) {
			return { containerType: 'Form', containerLabel: 'Форма', placement: {} };
		}
		if (CONTAINER_ITEM_TYPES.has(sel.item.type)) {
			return {
				containerType: sel.item.type,
				containerLabel: sel.item.name,
				placement: { parentName: sel.item.name },
			};
		}
		const lastSlash = sel.key ? sel.key.lastIndexOf('/') : -1;
		const parentKey = lastSlash > 0 ? sel.key.slice(0, lastSlash) : '';
		const parentNode = parentKey ? findNode(tree, parentKey) : null;
		return {
			containerType: parentNode && parentNode.item ? parentNode.item.type : 'Form',
			containerLabel: (parentNode && parentNode.item && parentNode.item.name) || 'Форма',
			placement: { afterItemName: sel.item.name },
		};
	};
	if (moveItemUpBtn) {
		moveItemUpBtn.addEventListener('click', () => {
			const sel = state.selected && state.selected !== '__form__' ? findNode(tree, state.selected) : null;
			if (sel && sel.item && sel.item.name) {
				vscode.postMessage({ type: 'moveFormItem', itemName: sel.item.name, direction: 'up' });
			}
		});
	}
	if (moveItemDownBtn) {
		moveItemDownBtn.addEventListener('click', () => {
			const sel = state.selected && state.selected !== '__form__' ? findNode(tree, state.selected) : null;
			if (sel && sel.item && sel.item.name) {
				vscode.postMessage({ type: 'moveFormItem', itemName: sel.item.name, direction: 'down' });
			}
		});
	}
	if (delFormItemBtn) {
		delFormItemBtn.addEventListener('click', () => {
			const sel = state.selected && state.selected !== '__form__' ? findNode(tree, state.selected) : null;
			if (sel && sel.item && sel.item.name) {
				vscode.postMessage({ type: 'deleteFormItem', itemName: sel.item.name });
			}
		});
	}

	const addAttrBtn = document.getElementById('addAttrBtn');
	if (addAttrBtn) {
		addAttrBtn.addEventListener('click', () => vscode.postMessage({ type: 'addFormAttribute' }));
	}
	const addAttrColBtn = document.getElementById('addAttrColBtn');
	if (addAttrColBtn) {
		addAttrColBtn.addEventListener('click', () => {
			const parentName = (state.selectedFormAttr && state.selectedFormAttr.name)
				|| (state.selectedFormCol && state.selectedFormCol.parentAttrName);
			if (parentName) {
				vscode.postMessage({ type: 'addFormAttributeColumn', parentAttrName: parentName });
			}
		});
	}
	const delAttrBtn = document.getElementById('delAttrBtn');
	if (delAttrBtn) {
		delAttrBtn.addEventListener('click', () => {
			if (state.selectedFormCol) {
				vscode.postMessage({
					type: 'deleteFormAttributeColumn',
					parentAttrName: state.selectedFormCol.parentAttrName,
					colName: state.selectedFormCol.name,
				});
			} else if (state.selectedFormAttr && !state.selectedFormAttr.main) {
				vscode.postMessage({ type: 'deleteFormAttribute', attrName: state.selectedFormAttr.name });
			}
		});
	}

	const moveAttrUpBtn = document.getElementById('moveAttrUpBtn');
	const moveAttrDownBtn = document.getElementById('moveAttrDownBtn');
	const moveSelectedAttr = (direction) => {
		if (!canEditAttributes) { return; }
		if (state.selectedFormCol) {
			vscode.postMessage({
				type: 'moveFormAttributeColumn',
				parentAttrName: state.selectedFormCol.parentAttrName,
				colName: state.selectedFormCol.name,
				direction,
			});
		} else if (state.selectedFormAttr) {
			vscode.postMessage({
				type: 'moveFormAttribute',
				attrName: state.selectedFormAttr.name,
				direction,
			});
		}
	};
	if (moveAttrUpBtn) {
		moveAttrUpBtn.addEventListener('click', () => moveSelectedAttr('up'));
	}
	if (moveAttrDownBtn) {
		moveAttrDownBtn.addEventListener('click', () => moveSelectedAttr('down'));
	}
	const addCmdBtn = document.getElementById('addCmdBtn');
	if (addCmdBtn) {
		addCmdBtn.addEventListener('click', () => vscode.postMessage({ type: 'addFormCommand' }));
	}
	const moveCmdUpBtn = document.getElementById('moveCmdUpBtn');
	const moveCmdDownBtn = document.getElementById('moveCmdDownBtn');
	if (moveCmdUpBtn) {
		moveCmdUpBtn.addEventListener('click', () => {
			if (canEditAttributes && state.selectedCommand) {
				vscode.postMessage({ type: 'moveFormCommand', commandName: state.selectedCommand, direction: 'up' });
			}
		});
	}
	if (moveCmdDownBtn) {
		moveCmdDownBtn.addEventListener('click', () => {
			if (canEditAttributes && state.selectedCommand) {
				vscode.postMessage({ type: 'moveFormCommand', commandName: state.selectedCommand, direction: 'down' });
			}
		});
	}
	const delCmdBtn = document.getElementById('delCmdBtn');
	if (delCmdBtn) {
		delCmdBtn.addEventListener('click', () => {
			if (state.selectedCommand) {
				vscode.postMessage({ type: 'deleteFormCommand', commandName: state.selectedCommand });
			}
		});
	}
	const addParamBtn = document.getElementById('addParamBtn');
	if (addParamBtn) {
		addParamBtn.addEventListener('click', () => vscode.postMessage({ type: 'addFormParameter' }));
	}
	const delParamBtn = document.getElementById('delParamBtn');
	if (delParamBtn) {
		delParamBtn.addEventListener('click', () => {
			if (state.selectedParam) {
				vscode.postMessage({ type: 'deleteFormParameter', paramName: state.selectedParam });
			}
		});
	}
	for (const sub of document.querySelectorAll('.pane-subtab')) {
		sub.addEventListener('click', () => {
			state.commandSubtab = sub.dataset.subtab;
			for (const other of document.querySelectorAll('.pane-subtab')) {
				other.classList.toggle('is-active', other === sub);
			}
			if (state.commandSubtab === 'global' && !globalCommandsLoaded && !globalCommandsRequested) {
				globalCommandsRequested = true;
				vscode.postMessage({ type: 'requestGlobalCommands' });
			}
			renderData();
		});
	}
	const dataSearch = document.getElementById('dataSearch');
	if (dataSearch) {
		dataSearch.addEventListener('input', () => {
			state.dataSearch = dataSearch.value;
			renderData();
		});
	}
	const dataSearchClear = document.getElementById('dataSearchClear');
	if (dataSearchClear && dataSearch) {
		dataSearchClear.addEventListener('click', () => {
			dataSearch.value = '';
			state.dataSearch = '';
			renderData();
		});
	}

	const openTypeEditorModal = setUpTypeEditorModal();
	const dataPathModal = setUpDataPathModal();
	const mainTableModal = setUpMainTableModal();
	const keyFieldsModal = setUpKeyFieldsModal();
	const queryBuilderModal = setUpQueryBuilderModal();
	const dynamicListModal = setUpDynamicListModal(mainTableModal, keyFieldsModal, queryBuilderModal);
	const addItemTypeModal = setUpAddItemTypeModal();
	const addTableColumnsModal = setUpAddTableColumnsModal();
	const rolesAccessModal = setUpRolesAccessModal();
	const functionalOptionsModal = setUpFunctionalOptionsModal();
	const commandPickerModal = setUpCommandPickerModal();
	const picturePickerModal = setUpPicturePickerModal();
	const createHandlerModal = setUpCreateHandlerModal();
	const conditionalAppearanceModal = setUpConditionalAppearanceModal();
	if (addFormItemBtn) {
		addFormItemBtn.addEventListener('click', () => {
			addItemTypeModal.open(selectedContainerContext());
		});
	}
	setUpAutoHostTheme();
	setUpPreviewViewportControls();
	setUpContextMenu();
	setUpSplitters();
	const handlePaletteMessage = setUpPropsPane();
	watchPreviewWidth();

	const undoBtn = document.getElementById('undoBtn');
	const redoBtn = document.getElementById('redoBtn');
	const validateFormBtn = document.getElementById('validateFormBtn');
	const validationBanner = document.getElementById('validationBanner');
	const validationSummary = document.getElementById('validationSummary');
	const validationList = document.getElementById('validationList');
	const validationCloseBtn = document.getElementById('validationCloseBtn');

	function syncUndoRedoButtons() {
		if (undoBtn) { undoBtn.disabled = !(canEditAttributes && canUndo); }
		if (redoBtn) { redoBtn.disabled = !(canEditAttributes && canRedo); }
	}
	syncUndoRedoButtons();

	if (undoBtn) {
		undoBtn.addEventListener('click', () => {
			if (canEditAttributes && canUndo) {
				vscode.postMessage({ type: 'undoFormEdit' });
			}
		});
	}
	if (redoBtn) {
		redoBtn.addEventListener('click', () => {
			if (canEditAttributes && canRedo) {
				vscode.postMessage({ type: 'redoFormEdit' });
			}
		});
	}
	if (validateFormBtn) {
		validateFormBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'validateForm' });
		});
	}
	if (validationCloseBtn && validationBanner) {
		validationCloseBtn.addEventListener('click', () => {
			validationBanner.classList.add('hidden');
		});
	}

	function focusValidationTarget(issue) {
		if (!issue) { return; }
		const kind = issue.targetKind;
		const name = issue.targetName;
		if (kind === 'form' || !name) {
			select('__form__');
			return;
		}
		if (kind === 'item') {
			const matched = findNodeByItemName(tree, name);
			if (matched) {
				const chain = nodeChain(matched.key);
				state.collapsed.delete('__form__');
				for (const c of chain.slice(0, -1)) {
					state.collapsed.delete(c.key);
				}
				select(matched.key);
			}
			return;
		}
		if (kind === 'attribute') {
			state.dataTab = 'attributes';
			lastSelectionScope = 'data';
			const attr = (content.attributes || []).find((a) => a.name === name);
			state.selectedAttr = 'attr.' + name;
			state.selectedFormCol = null;
			state.selectedFormAttr = {
				name: name,
				type: normalizeTypeToken((attr && attr.type && attr.type.types && attr.type.types[0]) || ''),
				main: Boolean(attr && attr.main),
			};
			for (const tab of document.querySelectorAll('.pane-tab')) {
				tab.classList.toggle('is-active', tab.dataset.tab === 'attributes');
			}
			renderData();
			vscode.postMessage({
				type: 'selectDataAttribute',
				attribute: { name: name, title: (attr && attr.title) || name, main: Boolean(attr && attr.main), isFormAttribute: true },
			});
			return;
		}
		if (kind === 'command') {
			state.dataTab = 'commands';
			state.commandSubtab = 'form';
			lastSelectionScope = 'data';
			state.selectedCommand = name;
			for (const tab of document.querySelectorAll('.pane-tab')) {
				tab.classList.toggle('is-active', tab.dataset.tab === 'commands');
			}
			for (const sub of document.querySelectorAll('.pane-subtab')) {
				sub.classList.toggle('is-active', sub.dataset.subtab === 'form');
			}
			renderData();
			vscode.postMessage({ type: 'selectFormCommand', commandName: name });
		}
	}

	function renderValidationResult(res) {
		if (!validationBanner || !validationSummary || !validationList) { return; }
		const issues = Array.isArray(res && res.issues) ? res.issues : [];
		const badgeCountEl = document.getElementById('validateBadgeCount');
		const statusPillEl = document.getElementById('statusValidationPill');
		if (badgeCountEl) {
			badgeCountEl.textContent = String(issues.length);
			badgeCountEl.classList.toggle('hidden', issues.length === 0);
		}
		if (statusPillEl) {
			statusPillEl.classList.toggle('is-ok', issues.length === 0);
			statusPillEl.classList.toggle('is-warn', issues.length > 0);
			statusPillEl.textContent = issues.length === 0 ? '✓ Форма корректна' : `⚠ Замечаний: ${issues.length}`;
		}
		validationBanner.classList.remove('hidden', 'is-ok', 'is-error');
		validationList.textContent = '';
		if (issues.length === 0) {
			validationBanner.classList.add('is-ok');
			validationSummary.textContent = 'Проверка формы пройдена: ошибок и предупреждений не найдено.';
			return;
		}
		const errCount = issues.filter((i) => i.severity === 'error').length;
		const warnCount = issues.filter((i) => i.severity === 'warning').length;
		if (errCount > 0) {
			validationBanner.classList.add('is-error');
		}
		validationSummary.textContent = `Результаты проверки: ошибок — ${errCount}, предупреждений — ${warnCount}`;
		for (const issue of issues) {
			const li = element('li', 'fv-validation-item');
			const sevLabel = issue.severity === 'error' ? 'Ошибка' : issue.severity === 'warning' ? 'Предупр.' : 'Инфо';
			const badge = element('span', 'fv-validation-badge is-' + (issue.severity || 'info'), sevLabel);
			li.append(badge);
			const text = issue.targetName ? `[${issue.targetName}] ${issue.message}` : issue.message;
			li.append(element('span', null, text));
			li.addEventListener('click', () => focusValidationTarget(issue));
			validationList.append(li);
		}
	}

	const formSearchInput = document.getElementById('formSearchInput');
	const formSearchClear = document.getElementById('formSearchClear');
	const formSearchResults = document.getElementById('formSearchResults');

	function renderFormSearchResults() {
		if (!formSearchResults) { return; }
		const q = (formSearchQuery || '').trim().toLowerCase();
		formSearchResults.textContent = '';
		if (!q) {
			formSearchResults.classList.add('hidden');
			return;
		}
		const hits = [];
		for (const attr of content.attributes || []) {
			const aName = attr.name || '';
			if (aName && (aName + ' ' + (attr.title || '')).toLowerCase().includes(q)) {
				hits.push({ kind: 'attribute', name: aName, label: aName, badge: 'Реквизит' });
			}
			for (const col of attr.columns || []) {
				const cName = col.name || '';
				if (cName && (cName + ' ' + (col.title || '')).toLowerCase().includes(q)) {
					hits.push({ kind: 'column', parentAttrName: aName, name: cName, label: aName + '.' + cName, badge: 'Колонка' });
				}
			}
		}
		for (const cmd of content.commands || []) {
			const cmdName = cmd.name || '';
			if (cmdName && (cmdName + ' ' + (cmd.title || '') + ' ' + (cmd.action || '')).toLowerCase().includes(q)) {
				hits.push({ kind: 'command', name: cmdName, label: cmdName, badge: 'Команда' });
			}
		}
		if (hits.length === 0) {
			formSearchResults.classList.add('hidden');
			return;
		}
		formSearchResults.classList.remove('hidden');
		for (const hit of hits.slice(0, 20)) {
			const row = element('div', 'fv-search-item');
			row.append(element('span', null, hit.label));
			row.append(element('span', 'tree-type', hit.badge));
			row.addEventListener('click', () => {
				if (hit.kind === 'command') {
					focusValidationTarget({ targetKind: 'command', targetName: hit.name });
				} else if (hit.kind === 'column') {
					state.dataTab = 'attributes';
					lastSelectionScope = 'data';
					state.collapsedAttrs.delete('attr.' + hit.parentAttrName);
					state.selectedAttr = 'attr.' + hit.parentAttrName + '.col.' + hit.name;
					state.selectedFormAttr = null;
					state.selectedFormCol = { parentAttrName: hit.parentAttrName, name: hit.name };
					for (const tab of document.querySelectorAll('.pane-tab')) {
						tab.classList.toggle('is-active', tab.dataset.tab === 'attributes');
					}
					renderData();
					vscode.postMessage({
						type: 'selectDataAttribute',
						attribute: { name: hit.name, title: hit.name, isFormColumn: true, parentAttrName: hit.parentAttrName },
					});
				} else {
					focusValidationTarget({ targetKind: 'attribute', targetName: hit.name });
				}
			});
			formSearchResults.append(row);
		}
	}

	if (formSearchInput) {
		formSearchInput.addEventListener('input', () => {
			formSearchQuery = formSearchInput.value;
			renderTree();
			renderFormSearchResults();
		});
	}
	if (formSearchClear && formSearchInput) {
		formSearchClear.addEventListener('click', () => {
			formSearchInput.value = '';
			formSearchQuery = '';
			renderTree();
			renderFormSearchResults();
		});
	}

	function isEditableFocusTarget(target) {
		if (!target || typeof target.closest !== 'function') { return false; }
		return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
	}

	function triggerSaveShortcut() {
		const active = document.activeElement;
		const saveBtnEl = document.getElementById('propsSaveBtn');
		if (active && active !== saveBtnEl && typeof active.blur === 'function') {
			active.blur();
		}
		if (saveBtnEl && !saveBtnEl.disabled) {
			saveBtnEl.click();
		} else {
			vscode.postMessage({ type: 'saveFormModule' });
		}
	}

	document.addEventListener('keydown', (ev) => {
		const isCtrlOrMeta = ev.ctrlKey || ev.metaKey;
		const isS = isCtrlOrMeta && !ev.altKey && (ev.key === 's' || ev.key === 'S' || ev.key === 'ы' || ev.key === 'Ы');
		if (isS && openModalStack.length === 0) {
			ev.preventDefault();
			triggerSaveShortcut();
			return;
		}
		if (openModalStack.length > 0) {
			return;
		}
		const isF = isCtrlOrMeta && !ev.altKey && (ev.key === 'f' || ev.key === 'F' || ev.key === 'а' || ev.key === 'А');
		if (isF && formSearchInput) {
			ev.preventDefault();
			formSearchInput.focus();
			formSearchInput.select();
			return;
		}
		if (isEditableFocusTarget(ev.target)) {
			return;
		}
		const isZ = isCtrlOrMeta && !ev.altKey && (ev.key === 'z' || ev.key === 'Z' || ev.key === 'я' || ev.key === 'Я');
		const isY = isCtrlOrMeta && !ev.altKey && (ev.key === 'y' || ev.key === 'Y' || ev.key === 'н' || ev.key === 'Н');
		if (isZ && !ev.shiftKey) {
			if (canEditAttributes && canUndo) {
				ev.preventDefault();
				vscode.postMessage({ type: 'undoFormEdit' });
			}
			return;
		}
		if (isY || (isZ && ev.shiftKey)) {
			if (canEditAttributes && canRedo) {
				ev.preventDefault();
				vscode.postMessage({ type: 'redoFormEdit' });
			}
			return;
		}
		if (ev.altKey && !isCtrlOrMeta && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
			if (!canEditAttributes) { return; }
			const dir = ev.key === 'ArrowUp' ? 'up' : 'down';
			if (lastSelectionScope === 'data') {
				if (state.dataTab === 'commands' && state.commandSubtab === 'form' && state.selectedCommand) {
					ev.preventDefault();
					vscode.postMessage({ type: 'moveFormCommand', commandName: state.selectedCommand, direction: dir });
				} else if (state.dataTab === 'attributes' && (state.selectedFormCol || state.selectedFormAttr)) {
					ev.preventDefault();
					moveSelectedAttr(dir);
				}
			} else if (state.selected && state.selected !== '__form__') {
				const sel = findNode(tree, state.selected);
				if (sel && sel.item && sel.item.name) {
					ev.preventDefault();
					vscode.postMessage({ type: 'moveFormItem', itemName: sel.item.name, direction: dir });
				}
			}
			return;
		}
		if (!isCtrlOrMeta && !ev.altKey && ev.key === 'Delete') {
			if (!canEditAttributes) { return; }
			if (lastSelectionScope === 'data') {
				if (state.dataTab === 'attributes') {
					if (state.selectedFormCol) {
						ev.preventDefault();
						vscode.postMessage({
							type: 'deleteFormAttributeColumn',
							parentAttrName: state.selectedFormCol.parentAttrName,
							colName: state.selectedFormCol.name,
						});
					} else if (state.selectedFormAttr && !state.selectedFormAttr.main) {
						ev.preventDefault();
						vscode.postMessage({ type: 'deleteFormAttribute', attrName: state.selectedFormAttr.name });
					}
				} else if (state.dataTab === 'commands' && state.commandSubtab === 'form' && state.selectedCommand) {
					ev.preventDefault();
					vscode.postMessage({ type: 'deleteFormCommand', commandName: state.selectedCommand });
				} else if (state.dataTab === 'parameters' && state.selectedParam) {
					ev.preventDefault();
					vscode.postMessage({ type: 'deleteFormParameter', paramName: state.selectedParam });
				}
			} else if (state.selected && state.selected !== '__form__') {
				const sel = findNode(tree, state.selected);
				if (sel && sel.item && sel.item.name) {
					ev.preventDefault();
					vscode.postMessage({ type: 'deleteFormItem', itemName: sel.item.name });
				}
			}
			return;
		}
		if (!isCtrlOrMeta && !ev.altKey && ev.key === 'Insert') {
			if (canEditAttributes) {
				ev.preventDefault();
				addItemTypeModal.open(selectedContainerContext());
			}
			return;
		}
		if (!isCtrlOrMeta && !ev.altKey && ev.key === 'F2') {
			ev.preventDefault();
			const layoutEl = document.getElementById('layout');
			const toggleBtnEl = document.getElementById('togglePropsBtn');
			if (layoutEl && layoutEl.classList.contains('is-props-collapsed')) {
				layoutEl.classList.remove('is-props-collapsed');
				if (toggleBtnEl) { toggleBtnEl.classList.add('is-active'); }
			}
			handlePaletteMessage({ type: 'focusFirstKey', keys: ['name', 'Title', 'title'] });
			return;
		}
		if (!isCtrlOrMeta && !ev.altKey && ev.key === 'F12') {
			ev.preventDefault();
			if (lastSelectionScope === 'data') {
				if (state.dataTab === 'commands' && state.commandSubtab === 'form' && state.selectedCommand) {
					vscode.postMessage({ type: 'openHandler', handler: 'Form.Command.' + state.selectedCommand });
				} else if (state.dataTab === 'events' && state.selectedEvent) {
					const evObj = (content.events || []).find((e) => e.name === state.selectedEvent);
					vscode.postMessage({ type: 'openHandler', eventName: state.selectedEvent, handler: (evObj && evObj.handler) || '' });
				} else {
					vscode.postMessage({ type: 'openModule' });
				}
			} else if (state.selected === '__form__') {
				const firstEv = (content.events || []).find((e) => e.handler);
				if (firstEv) {
					vscode.postMessage({ type: 'openHandler', eventName: firstEv.name, handler: firstEv.handler });
				} else {
					vscode.postMessage({ type: 'openModule' });
				}
			} else if (state.selected) {
				const sel = findNode(tree, state.selected);
				if (sel && sel.item) {
					const cmdRef = (sel.item.properties && sel.item.properties.CommandName) || '';
					if (sel.item.type === 'Button' && cmdRef.startsWith('Form.Command.')) {
						vscode.postMessage({ type: 'openHandler', handler: cmdRef });
					} else if (Array.isArray(sel.item.events) && sel.item.events.length > 0) {
						const ev0 = sel.item.events[0];
						vscode.postMessage({
							type: 'openHandler',
							handler: ev0.handler || '',
							eventName: ev0.name,
							itemName: sel.item.name,
						});
					} else {
						vscode.postMessage({ type: 'openModule' });
					}
				}
			}
		}
	});

	window.addEventListener('message', (event) => {
		if (!event.data) {
			return;
		}
		if (
			event.data.type === 'paletteState' ||
			event.data.type === 'paletteRebuilt' ||
			event.data.type === 'paletteApplied' ||
			event.data.type === 'focusPaletteRow' ||
			event.data.type === 'setDraftValue'
		) {
			handlePaletteMessage(event.data);
			return;
		}
		if (event.data.type === 'agyThemeChanged' && event.data.uiTheme) {
			data = Object.assign({}, data, { uiTheme: event.data.uiTheme });
			applyAgyUiTheme(event.data.uiTheme);
			return;
		}
		if (event.data.type === 'init') {
			hydrateFormViewer(event.data.payload || event.data);
			return;
		}
		if (event.data.type === 'commandPickerData') {
			commandPickerModal.open(event.data);
			return;
		}
		if (event.data.type === 'picturePickerData') {
			picturePickerModal.open(event.data);
			return;
		}
		if (event.data.type === 'promptCreateHandler') {
			createHandlerModal.open(event.data);
			return;
		}
		if (event.data.type === 'formValidationResult') {
			renderValidationResult(event.data);
			return;
		}
		if (event.data.type === 'openQueryBuilderModal') {
			dynamicListModal.openQueryBuilderModal(event.data);
			return;
		}
		if (event.data.type === 'qbApplyToDynamicList') {
			dynamicListModal.setQueryText(
				event.data.queryText || '',
				event.data.sourceTables,
				event.data.extractedParams
			);
			return;
		}
		if (event.data.type === 'openTypeEditor' && event.data.payload) {
			openTypeEditorModal(event.data.payload);
			return;
		}
		if (event.data.type === 'openDataPathPicker' && event.data.payload) {
			dataPathModal.open(event.data.payload);
			return;
		}
		if (event.data.type === 'openMainTableModal' && event.data.payload) {
			mainTableModal.open(event.data.payload);
			return;
		}
		if (event.data.type === 'mainTableCatalogLoaded') {
			mainTableModal.setCatalog(event.data.catalog || []);
			return;
		}
		if (event.data.type === 'typeCatalogLoaded') {
			typeCatalogRequested = false;
			if (event.data.typeCatalog) {
				typeCatalog = normalizeTypeCatalog(event.data.typeCatalog);
			}
			if (typeof refreshOpenTypeEditorModal === 'function') {
				refreshOpenTypeEditorModal();
			}
			return;
		}
		if (event.data.type === 'globalCommandsLoaded') {
			globalCommandsLoaded = true;
			globalCommandsRequested = false;
			if (event.data.globalCommands) {
				globalCommands = normalizeGlobalCommands(event.data.globalCommands);
			}
			if (state.dataTab === 'commands' && state.commandSubtab === 'global') {
				renderData();
			}
			return;
		}
		if (event.data.type === 'commandInterfaceAvailableLoaded') {
			commandInterfaceAvailableLoaded = true;
			commandInterfaceAvailableRequested = false;
			if (event.data.commandInterface) {
				content = { ...content, commandInterface: event.data.commandInterface };
			}
			if (state.leftTab === 'cmdInterface') {
				renderCommandInterface();
			}
			return;
		}
		if (event.data.type === 'openDynamicListModal' && event.data.payload) {
			dynamicListModal.open(event.data.payload);
			return;
		}
		if (event.data.type === 'dynamicListQueryGenerated') {
			dynamicListModal.setQueryText(
				event.data.queryText || '',
				event.data.sourceTables,
				event.data.extractedParams
			);
			return;
		}
		if (event.data.type === 'dynamicListSaveResult') {
			dynamicListModal.handleSaveResult(event.data);
			return;
		}
		if (event.data.type === 'queryDbCatalogLoaded') {
			queryBuilderModal.setDbCatalog(event.data.catalog || []);
			return;
		}
		if (event.data.type === 'queryDbTableFieldsLoaded' && event.data.queryTable) {
			queryBuilderModal.setTableFields(event.data.queryTable, event.data.fields || []);
			return;
		}
		if (event.data.type === 'queryBatchesParsed' && Array.isArray(event.data.batches)) {
			queryBuilderModal.applyParsedBatches(event.data.batches, event.data.extractedParams || []);
			return;
		}
		if (event.data.type === 'queryAstParsed' && event.data.queryModel) {
			queryBuilderModal.applyParsedModel(event.data.queryModel);
			return;
		}
		if (event.data.type === 'queryTextBuiltFromAst') {
			queryBuilderModal.handleBuiltQuery(event.data);
			return;
		}
		if (event.data.type === 'promptAddTableColumns' && event.data.payload) {
			addTableColumnsModal.open(event.data.payload);
			return;
		}
		if (event.data.type === 'openRolesAccessModal' && event.data.payload) {
			rolesAccessModal.open(event.data.payload);
			return;
		}
		if (event.data.type === 'openFunctionalOptionsModal' && event.data.payload) {
			functionalOptionsModal.open(event.data.payload);
			return;
		}
		if (event.data.type === 'openConditionalAppearanceModal') {
			conditionalAppearanceModal.open(event.data.payload || event.data);
			return;
		}
		if (event.data.type === 'conditionalAppearanceSaved') {
			conditionalAppearanceModal.onSaved(event.data);
			return;
		}
		if (event.data.type === 'selectCreatedEntity') {
			const msg = event.data;
			if (msg.entityKind === 'attribute' && msg.name) {
				state.dataTab = 'attributes';
				state.selectedAttr = 'attr.' + msg.name;
				state.selectedFormCol = null;
				const attr = (content.attributes || []).find((a) => a.name === msg.name);
				state.selectedFormAttr = {
					name: msg.name,
					type: normalizeTypeToken((attr && attr.type && attr.type.types && attr.type.types[0]) || 'String'),
					main: false,
				};
				if (ownerAttributeTree[msg.name] && !(attr && attr.columns && attr.columns.length > 0)) {
					state.collapsedAttrs.add('attr.' + msg.name);
				}
				for (const tab of document.querySelectorAll('.pane-tab')) {
					tab.classList.toggle('is-active', tab.dataset.tab === 'attributes');
				}
				renderData();
				vscode.postMessage({
					type: 'selectDataAttribute',
					attribute: { name: msg.name, title: (attr && attr.title) || msg.name, isFormAttribute: true },
				});
			} else if (msg.entityKind === 'column' && msg.name && msg.parentAttrName) {
				state.dataTab = 'attributes';
				state.collapsedAttrs.delete('attr.' + msg.parentAttrName);
				state.selectedAttr = 'attr.' + msg.parentAttrName + '.col.' + msg.name;
				state.selectedFormAttr = null;
				state.selectedFormCol = { parentAttrName: msg.parentAttrName, name: msg.name };
				renderData();
				vscode.postMessage({
					type: 'selectDataAttribute',
					attribute: { name: msg.name, title: msg.name, isFormColumn: true, parentAttrName: msg.parentAttrName },
				});
			} else if (msg.entityKind === 'command' && msg.name) {
				state.dataTab = 'commands';
				state.commandSubtab = 'form';
				state.selectedCommand = msg.name;
				for (const tab of document.querySelectorAll('.pane-tab')) {
					tab.classList.toggle('is-active', tab.dataset.tab === 'commands');
				}
				for (const sub of document.querySelectorAll('.pane-subtab')) {
					sub.classList.toggle('is-active', sub.dataset.subtab === 'form');
				}
				renderData();
				vscode.postMessage({ type: 'selectFormCommand', commandName: msg.name });
			} else if (msg.entityKind === 'parameter' && msg.name) {
				state.dataTab = 'parameters';
				state.selectedParam = msg.name;
				for (const tab of document.querySelectorAll('.pane-tab')) {
					tab.classList.toggle('is-active', tab.dataset.tab === 'parameters');
				}
				renderData();
				vscode.postMessage({ type: 'selectFormParameter', parameter: { name: msg.name } });
			}
			return;
		}
		if (event.data.type === 'attributeTypeExpanded' && event.data.refType) {
			refChildrenCache.set(event.data.refType, event.data.children || []);
			if (event.data.nodeKey) {
				state.loadingAttrKeys.delete(event.data.nodeKey);
			}
			renderData();
			dataPathModal.refreshIfOpen();
			return;
		}
		if (event.data.type === 'content') {
			content = event.data.content || {};
			if (event.data.ownerAttributeTree) {
				ownerAttributeTree = event.data.ownerAttributeTree;
			}
			if (event.data.dataPathTitles) {
				dataPathTitles = event.data.dataPathTitles;
			}
			if (event.data.dataPathTypes) {
				dataPathTypes = event.data.dataPathTypes;
			}
			if (event.data.commandTitles) {
				commandTitles = event.data.commandTitles;
			}
			if (Array.isArray(event.data.autoCommandBar)) {
				autoCommandBar = event.data.autoCommandBar;
			}
			if (Array.isArray(event.data.allStandardCommands)) {
				allStandardCommands = event.data.allStandardCommands;
			}
			if (event.data.tableKinds) {
				tableKinds = event.data.tableKinds;
			}
			if (Array.isArray(event.data.itemTypeCatalog) && event.data.itemTypeCatalog.length > 0) {
				formItemTypeCatalog = event.data.itemTypeCatalog;
			}
			if (event.data.canUndo !== undefined) {
				canUndo = Boolean(event.data.canUndo);
			}
			if (event.data.canRedo !== undefined) {
				canRedo = Boolean(event.data.canRedo);
			}
			syncUndoRedoButtons();
			syncCfeBanner();
			tree = withKeys(content.items, '');
			dataTypes = attributeTypes();
			if (event.data.selectItemName) {
				const matched = findNodeByItemName(tree, event.data.selectItemName);
				if (matched) {
					state.selected = matched.key;
					revealPage(matched.key);
					renderTree();
					renderPreview();
					renderData();
					renderCommandInterface();
					renderFormSearchResults();
					renderEngineBadgeAndCounts();
					renderBreadcrumbs();
					vscode.postMessage({ type: 'select', item: itemProperties(matched.item) });
					return;
				}
			}
			if (state.selected && state.selected !== '__form__' && !findNode(tree, state.selected)) {
				state.selected = null;
			}
			renderTree();
			renderPreview();
			renderData();
			renderCommandInterface();
			renderFormSearchResults();
			renderEngineBadgeAndCounts();
			renderBreadcrumbs();
		}
	});

	let hydratedOnce = false;
	function hydrateFormViewer(payload) {
		data = payload || {};
		syncReadonlyNotice(data.readonlyReason);
		content = data.content || {};
		layoutDefaults = data.layoutDefaults || {};
		dataPathTitles = data.dataPathTitles || {};
		dataPathTypes = data.dataPathTypes || {};
		ownerAttributeTree = data.ownerAttributeTree || {};
		canEditAttributes = Boolean(data.canEditAttributes);
		typeCatalog = normalizeTypeCatalog(data.typeCatalog);
		globalCommands = normalizeGlobalCommands(data.globalCommands);
		globalCommandsLoaded = Boolean(data.globalCommands);
		typeCatalogRequested = false;
		globalCommandsRequested = false;
		commandInterfaceAvailableRequested = false;
		commandInterfaceAvailableLoaded = Boolean(
			data.content &&
			data.content.commandInterface &&
			Array.isArray(data.content.commandInterface.availableCommands) &&
			data.content.commandInterface.availableCommands.length > 0
		);
		formEventsSpec = data.formEventsSpec || [];
		commandTitles = data.commandTitles || {};
		commandsAtRight = new Set(data.commandsAtRight || []);
		autoCommandBar = data.autoCommandBar || [];
		allStandardCommands = Array.isArray(data.allStandardCommands) ? data.allStandardCommands : [];
		tableCommandBar = data.tableCommandBar || {};
		tableKinds = data.tableKinds || {};
		canUndo = Boolean(data.canUndo);
		canRedo = Boolean(data.canRedo);
		autoCommandBarKnown = Boolean(data.autoCommandBarKnown);
		CA_COMPARISON_OPTIONS = Array.isArray(data.caComparisonTypes) && data.caComparisonTypes.length > 0
			? data.caComparisonTypes
			: DEFAULT_CA_COMPARISON_TYPES;
		formItemTypeCatalog = Array.isArray(data.itemTypeCatalog) && data.itemTypeCatalog.length > 0
			? data.itemTypeCatalog
			: DEFAULT_FORM_ITEM_TYPE_CATALOG;
		if (queryBuilderModal && typeof queryBuilderModal.setQlFunctions === 'function' && Array.isArray(data.qlFunctions)) {
			queryBuilderModal.setQlFunctions(data.qlFunctions);
		}
		const formTitleEl = document.querySelector('.form-title');
		if (formTitleEl && (data.formTitle || data.title)) {
			formTitleEl.textContent = data.formTitle || data.title;
		}
		if (!hydratedOnce) {
			state.collapsedAttrs.clear();
			for (const attr of content.attributes || []) {
				if (attr.name && !attr.main && ownerAttributeTree[attr.name] && !(attr.columns && attr.columns.length > 0)) {
					state.collapsedAttrs.add('attr.' + attr.name);
				}
			}
			hydratedOnce = true;
		}
		tree = withKeys(content.items, '');
		dataTypes = attributeTypes();
		syncUndoRedoButtons();
		applyAgyUiTheme(data.uiTheme);
		syncCfeBanner();
		renderTree();
		renderPreview();
		renderData();
		renderCommandInterface();
		renderFormSearchResults();
		renderEngineBadgeAndCounts();
		renderBreadcrumbs();
		syncStudioDock(state.leftTab === 'cmdInterface' ? 'cmdInterface' : 'elements');
	}

	function setUpAutoHostTheme() {
		const previewPane = document.querySelector('.pane-preview');
		const deriveThemeFromHost = (colorKind) => {
			const effectiveKind = colorKind || (document.body && document.body.dataset ? document.body.dataset.agyColorKind : '');
			if (effectiveKind === 'dark' || effectiveKind === 'highContrast' || effectiveKind === 'high-contrast') {
				return 'dark';
			}
			if (effectiveKind === 'light' || effectiveKind === 'highContrastLight' || effectiveKind === 'high-contrast-light') {
				return 'light';
			}
			const cls = document.body.classList;
			if (cls.contains('vscode-dark') || (cls.contains('vscode-high-contrast') && !cls.contains('vscode-high-contrast-light'))) {
				return 'dark';
			}
			return 'light';
		};
		const applyTheme = (theme) => {
			const isDark = theme === 'dark';
			if (previewPane) {
				previewPane.classList.toggle('is-theme-taxi', !isDark);
				previewPane.classList.toggle('is-theme-taxi-dark', isDark);
			}
		};
		syncAutoHostTheme = (colorKind) => {
			applyTheme(deriveThemeFromHost(colorKind));
			const host = document.getElementById('preview');
			if (host) {
				syncPreviewViewportLayout(host);
			}
		};
		applyTheme(deriveThemeFromHost(data.uiTheme && data.uiTheme.colorThemeKind));
		if (typeof MutationObserver === 'function' && document.body) {
			const themeObserver = new MutationObserver(() => {
				applyTheme(deriveThemeFromHost());
			});
			themeObserver.observe(document.body, {
				attributes: true,
				attributeFilter: ['class', 'data-agy-color-kind'],
			});
		}
	}

	function setUpPreviewViewportControls() {
		const viewportSelect = document.getElementById('previewViewportSelect');
		const scaleSelect = document.getElementById('previewScaleSelect');
		const saveState = () => {
			if (typeof vscode.setState !== 'function') {
				return;
			}
			const prev = (typeof vscode.getState === 'function' ? vscode.getState() : null) || {};
			vscode.setState(Object.assign({}, prev, {
				previewViewport: previewViewport,
				previewScale: previewScale,
			}));
		};
		if (viewportSelect) {
			viewportSelect.value = previewViewport;
			viewportSelect.addEventListener('change', () => {
				const next = viewportSelect.value;
				previewViewport = Object.prototype.hasOwnProperty.call(PREVIEW_VIEWPORTS, next) ? next : 'auto';
				saveState();
				const host = document.getElementById('preview');
				if (host) {
					syncPreviewViewportLayout(host);
				}
			});
		}
		if (scaleSelect) {
			scaleSelect.value = String(previewScale);
			scaleSelect.addEventListener('change', () => {
				const next = Number(scaleSelect.value);
				previewScale = PREVIEW_SCALES.includes(next) ? next : 1;
				saveState();
				const host = document.getElementById('preview');
				if (host) {
					syncPreviewViewportLayout(host);
				}
			});
		}
	}

	function setUpPropsPane() {
		const layout = document.getElementById('layout');
		const toggleBtn = document.getElementById('togglePropsBtn');
		const search = document.getElementById('propsSearch');
		const sortToggle = document.getElementById('propsSortToggle');
		const header = document.getElementById('propsHeader');
		const list = document.getElementById('propsList');
		const hint = document.getElementById('propsHint');
		const saveBar = document.getElementById('propsSaveBar');
		const saveStatus = document.getElementById('propsSaveStatus');
		const saveBtn = document.getElementById('propsSaveBtn');

		let currentState;
		let canEdit = false;
		let alphabetical = false;
		let propsFilterMode = 'all';
		let selectedRowKey;
		const draft = new Map();
		const collapsedPropGroups = new Set();

		const filterButtons = [
			{ id: 'propsFilterAll', mode: 'all' },
			{ id: 'propsFilterModified', mode: 'modified' },
			{ id: 'propsFilterEvents', mode: 'events' },
		];
		for (const fb of filterButtons) {
			const el = document.getElementById(fb.id);
			if (el) {
				el.addEventListener('click', () => {
					propsFilterMode = fb.mode;
					for (const other of filterButtons) {
						const oe = document.getElementById(other.id);
						if (oe) { oe.classList.toggle('is-active', other.mode === propsFilterMode); }
					}
					render();
				});
			}
		}

		if (toggleBtn && layout) {
			toggleBtn.addEventListener('click', () => {
				const collapsed = layout.classList.toggle('is-props-collapsed');
				toggleBtn.classList.toggle('is-active', !collapsed);
			});
		}

		const displayText = (row) => {
			const val = row.value || '';
			if (row.kind === 'boolean') {
				return val === 'true' ? 'Да' : val === 'false' ? 'Нет' : val;
			}
			if (row.options && row.kind !== 'event') {
				const known = row.options.find((o) => o.value === val);
				return known ? known.label : val;
			}
			return val;
		};

		const showHint = (row) => {
			if (!hint) { return; }
			hint.textContent = '';
			if (!row) { return; }
			hint.append(element('div', 'pp-hint-name', row.label));
			hint.append(element('div', null, row.hint || row.key));
		};

		const syncSaveBar = () => {
			if (!saveBar || !saveBtn || !saveStatus) { return; }
			saveBar.classList.toggle('is-shown', canEdit);
			saveBtn.disabled = draft.size === 0;
			if (draft.size > 0) {
				saveStatus.classList.remove('is-error');
				saveStatus.textContent = 'Изменено: ' + draft.size;
			}
		};

		const draftValue = (row) => (draft.has(row.key) ? draft.get(row.key) : (row.value || ''));

		const normalizeColorCss = (val) => {
			const v = String(val || '').trim();
			if (/^#[0-9a-fA-F]{6}$/.test(v)) { return v; }
			const rgb = /^(?:rgb\(\s*)?(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)?$/i.exec(v);
			if (rgb) {
				const hex = [rgb[1], rgb[2], rgb[3]]
					.map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0'))
					.join('');
				return '#' + hex;
			}
			return '';
		};

		const parseFontString = (val) => {
			const res = { name: '', height: '', scale: '', bold: false, italic: false, underline: false, strikeout: false };
			const raw = String(val || '').trim();
			if (!raw) { return res; }
			for (const part of raw.split(';').map((s) => s.trim()).filter(Boolean)) {
				const eq = part.indexOf('=');
				if (eq === -1) {
					if (!res.name) { res.name = part; }
					continue;
				}
				const k = part.slice(0, eq).trim().toLowerCase();
				const v = part.slice(eq + 1).trim();
				if (k === 'font' || k === 'facename') { res.name = v; }
				else if (k === 'height') { res.height = v; }
				else if (k === 'scale') { res.scale = v; }
				else if (k === 'bold') { res.bold = v === 'true'; }
				else if (k === 'italic') { res.italic = v === 'true'; }
				else if (k === 'underline') { res.underline = v === 'true'; }
				else if (k === 'strikeout') { res.strikeout = v === 'true'; }
			}
			return res;
		};

		const serializeFontObj = (f) => {
			const parts = [];
			if (f.name && f.name.trim()) { parts.push(f.name.trim()); }
			if (f.height && String(f.height).trim()) { parts.push('height=' + String(f.height).trim()); }
			if (f.scale && String(f.scale).trim()) { parts.push('scale=' + String(f.scale).trim()); }
			if (f.bold) { parts.push('bold=true'); }
			if (f.italic) { parts.push('italic=true'); }
			if (f.underline) { parts.push('underline=true'); }
			if (f.strikeout) { parts.push('strikeout=true'); }
			return parts.join('; ');
		};

		const formatShortcutEvent = (ev) => {
			if (!ev.ctrlKey && !ev.altKey && !ev.shiftKey && !ev.metaKey) {
				if (ev.key === 'Tab' || ev.key === 'Escape') { return null; }
			}
			const mods = [];
			if (ev.ctrlKey || ev.metaKey) { mods.push('Ctrl'); }
			if (ev.shiftKey) { mods.push('Shift'); }
			if (ev.altKey) { mods.push('Alt'); }
			const rawKey = ev.key;
			if (rawKey === 'Control' || rawKey === 'Shift' || rawKey === 'Alt' || rawKey === 'Meta' || rawKey === 'OS') {
				return undefined;
			}
			let keyName = rawKey;
			if (rawKey === ' ') { keyName = 'Space'; }
			else if (rawKey === 'ArrowUp') { keyName = 'Up'; }
			else if (rawKey === 'ArrowDown') { keyName = 'Down'; }
			else if (rawKey === 'ArrowLeft') { keyName = 'Left'; }
			else if (rawKey === 'ArrowRight') { keyName = 'Right'; }
			else if (rawKey.length === 1) { keyName = rawKey.toUpperCase(); }
			return mods.length > 0 ? mods.join('+') + '+' + keyName : keyName;
		};

		const edit = (row, line, value) => {
			if (value === (row.value || '')) {
				draft.delete(row.key);
			} else {
				draft.set(row.key, value);
			}
			line.classList.toggle('is-changed', draft.has(row.key));
			syncSaveBar();
			if (row.rebuilds) {
				vscode.postMessage({ type: 'palettePreview', edits: Object.fromEntries(draft) });
			}
		};

		const buildEditor = (row, line) => {
			if (row.kind === 'boolean') {
				const box = element('input');
				box.type = 'checkbox';
				box.checked = draftValue(row) === 'true';
				box.addEventListener('change', () => edit(row, line, box.checked ? 'true' : 'false'));
				return box;
			}
			if (row.kind === 'multiline') {
				const wrap = element('div');
				const field = element('textarea');
				field.value = draftValue(row);
				if (row.hint) {
					field.placeholder = row.hint;
				}
				field.addEventListener('input', () => edit(row, line, field.value));
				field.addEventListener('change', () => edit(row, line, field.value));
				wrap.append(field);
				if (row.hint) {
					wrap.append(element('div', 'pp-multiline-hint', row.hint));
				}
				return wrap;
			}
			if (row.kind === 'select' && row.options && row.options.length > 0) {
				const box = element('select');
				const val = draftValue(row);
				let known = false;
				for (const opt of row.options) {
					const node = element('option', null, opt.label);
					node.value = opt.value;
					if (opt.value === val) { node.selected = true; known = true; }
					box.append(node);
				}
				if (!known) {
					const node = element('option', null, val || ' ');
					node.value = val;
					node.selected = true;
					box.prepend(node);
				}
				box.addEventListener('change', () => edit(row, line, box.value));
				return box;
			}
			if (row.kind === 'event') {
				const wrap = element('div', 'pp-event-editor');
				const listId = 'pp-dl-' + row.key.replace(/[^A-Za-z0-9_-]/g, '_');
				const field = element('input');
				field.type = 'text';
				field.value = draftValue(row);
				field.placeholder = 'Выбрать или ввести...';
				field.setAttribute('list', listId);
				field.addEventListener('input', () => edit(row, line, field.value));
				field.addEventListener('change', () => edit(row, line, field.value));
				wrap.append(field);
				if (row.options && row.options.length > 0) {
					const dl = element('datalist');
					dl.id = listId;
					for (const opt of row.options) {
						const o = element('option');
						o.value = opt.value;
						dl.append(o);
					}
					wrap.append(dl);
				}
				const btn = element('button', 'pp-event-btn', '🔍');
				btn.type = 'button';
				btn.title = 'Открыть / создать обработчик в модуле';
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					vscode.postMessage({ type: 'paletteEventAction', key: row.key, handler: draftValue(row) });
				});
				wrap.append(btn);
				return wrap;
			}
			if (row.kind === 'dataPath') {
				const wrap = element('div', 'pp-event-editor');
				const field = element('input');
				field.type = 'text';
				field.value = draftValue(row);
				field.placeholder = 'Выбрать или ввести путь...';
				field.addEventListener('input', () => edit(row, line, field.value));
				field.addEventListener('change', () => edit(row, line, field.value));
				wrap.append(field);
				const btn = element('button', 'pp-event-btn', '...');
				btn.type = 'button';
				btn.title = 'Выбрать путь к данным из реквизитов формы';
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					dataPathModal.open({ key: row.key, currentValue: draftValue(row) });
				});
				wrap.append(btn);
				if (row.clearable) {
					const clr = element('button', 'pp-event-btn', '×');
					clr.type = 'button';
					clr.title = 'Очистить';
					clr.addEventListener('click', (ev) => {
						ev.stopPropagation();
						field.value = '';
						edit(row, line, '');
					});
					wrap.append(clr);
				}
				return wrap;
			}
			if (row.kind === 'commandName') {
				const wrap = element('div', 'pp-event-editor');
				const field = element('input');
				field.type = 'text';
				field.value = draftValue(row);
				field.placeholder = 'Form.Command.ИмяКоманды...';
				const goBtn = element('button', 'pp-event-btn', '🔍');
				goBtn.type = 'button';
				goBtn.title = 'Перейти к обработчику команды';
				const syncGoBtn = () => {
					goBtn.style.display = field.value.trim().startsWith('Form.Command.') ? '' : 'none';
				};
				syncGoBtn();
				field.addEventListener('input', () => {
					syncGoBtn();
					edit(row, line, field.value);
				});
				field.addEventListener('change', () => {
					syncGoBtn();
					edit(row, line, field.value);
				});
				wrap.append(field);
				const btn = element('button', 'pp-event-btn', '...');
				btn.type = 'button';
				btn.title = 'Выбрать команду';
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					vscode.postMessage({ type: 'openCommandPicker', key: row.key, currentValue: draftValue(row) });
				});
				wrap.append(btn);
				goBtn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					vscode.postMessage({ type: 'openHandler', handler: draftValue(row) });
				});
				wrap.append(goBtn);
				if (row.clearable) {
					const clr = element('button', 'pp-event-btn', '×');
					clr.type = 'button';
					clr.title = 'Очистить';
					clr.addEventListener('click', (ev) => {
						ev.stopPropagation();
						field.value = '';
						syncGoBtn();
						edit(row, line, '');
					});
					wrap.append(clr);
				}
				return wrap;
			}
			if (row.kind === 'picture') {
				const wrap = element('div', 'pp-event-editor');
				const field = element('input');
				field.type = 'text';
				field.value = draftValue(row);
				field.placeholder = 'StdPicture.* / CommonPicture.*';
				field.addEventListener('input', () => edit(row, line, field.value));
				field.addEventListener('change', () => edit(row, line, field.value));
				wrap.append(field);
				const btn = element('button', 'pp-event-btn', '...');
				btn.type = 'button';
				btn.title = 'Выбрать картинку';
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					vscode.postMessage({ type: 'openPicturePicker', key: row.key, currentValue: draftValue(row) });
				});
				wrap.append(btn);
				if (row.clearable !== false) {
					const clr = element('button', 'pp-event-btn', '×');
					clr.type = 'button';
					clr.title = 'Очистить';
					clr.addEventListener('click', (ev) => {
						ev.stopPropagation();
						field.value = '';
						edit(row, line, '');
					});
					wrap.append(clr);
				}
				return wrap;
			}
			if (row.kind === 'shortcut') {
				const wrap = element('div', 'pp-event-editor');
				const field = element('input');
				field.type = 'text';
				field.value = draftValue(row);
				field.placeholder = 'Нажмите клавишу...';
				field.addEventListener('keydown', (ev) => {
					if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && (ev.key === 's' || ev.key === 'S' || ev.key === 'ы' || ev.key === 'Ы')) {
						return;
					}
					const isClearKey = (ev.key === 'Delete' && (ev.ctrlKey || (!ev.altKey && !ev.shiftKey && !ev.metaKey)))
						|| (ev.key === 'Backspace' && (ev.shiftKey || (!ev.ctrlKey && !ev.altKey && !ev.metaKey)));
					if (isClearKey) {
						ev.preventDefault();
						field.value = '';
						edit(row, line, '');
						return;
					}
					const combo = formatShortcutEvent(ev);
					if (combo === null) { return; }
					ev.preventDefault();
					if (combo) {
						field.value = combo;
						edit(row, line, combo);
					}
				});
				field.addEventListener('input', () => edit(row, line, field.value));
				field.addEventListener('change', () => edit(row, line, field.value));
				wrap.append(field);
				if (row.clearable !== false) {
					const clr = element('button', 'pp-event-btn', '×');
					clr.type = 'button';
					clr.title = 'Очистить сочетание клавиш';
					clr.addEventListener('click', (ev) => {
						ev.stopPropagation();
						field.value = '';
						edit(row, line, '');
					});
					wrap.append(clr);
				}
				return wrap;
			}
			if (row.kind === 'color') {
				const wrap = element('div', 'pp-event-editor');
				const swatch = element('span', 'pp-color-swatch');
				const picker = element('input', 'pp-color-picker');
				picker.type = 'color';
				picker.title = 'Выбрать цвет RGB';
				const field = element('input');
				field.type = 'text';
				field.value = draftValue(row);
				field.placeholder = 'Auto / Style.* / #RRGGBB';
				const syncSwatch = () => {
					const css = normalizeColorCss(field.value);
					swatch.style.background = css || 'transparent';
					if (/^#[0-9a-fA-F]{6}$/.test(css)) {
						picker.value = css;
					}
				};
				syncSwatch();
				swatch.addEventListener('click', (ev) => {
					ev.stopPropagation();
					picker.click();
				});
				picker.addEventListener('input', () => {
					field.value = picker.value;
					syncSwatch();
					edit(row, line, field.value);
				});
				field.addEventListener('input', () => {
					syncSwatch();
					edit(row, line, field.value);
				});
				field.addEventListener('change', () => {
					syncSwatch();
					edit(row, line, field.value);
				});
				wrap.append(swatch, picker, field);
				if (row.clearable !== false) {
					const clr = element('button', 'pp-event-btn', '×');
					clr.type = 'button';
					clr.title = 'Очистить';
					clr.addEventListener('click', (ev) => {
						ev.stopPropagation();
						field.value = '';
						syncSwatch();
						edit(row, line, '');
					});
					wrap.append(clr);
				}
				return wrap;
			}
			if (row.kind === 'font') {
				const wrap = element('div', 'pp-font-wrap');
				const rowEd = element('div', 'pp-event-editor');
				const field = element('input');
				field.type = 'text';
				field.value = draftValue(row);
				field.placeholder = 'Style.* или Шрифт; height=...';
				const btn = element('button', 'pp-event-btn', 'Aa');
				btn.type = 'button';
				btn.title = 'Параметры шрифта';
				const pop = element('div', 'pp-font-popover hidden');
				const faceInput = element('input');
				faceInput.type = 'text';
				faceInput.placeholder = 'Имя / Style.*';
				const sizeInput = element('input');
				sizeInput.type = 'number';
				sizeInput.placeholder = 'Разм.';
				const scaleInput = element('input');
				scaleInput.type = 'number';
				scaleInput.placeholder = '%';
				const grid = element('div', 'pp-font-grid');
				grid.append(faceInput, sizeInput, scaleInput);
				const flags = element('div', 'pp-font-flags');
				const mkFlag = (lbl) => {
					const l = element('label');
					const c = element('input');
					c.type = 'checkbox';
					l.append(c, element('span', null, lbl));
					flags.append(l);
					return c;
				};
				const boldChk = mkFlag('Ж');
				const italicChk = mkFlag('К');
				const underChk = mkFlag('Ч');
				const strikeChk = mkFlag('З');
				const syncPopFromField = () => {
					const f = parseFontString(field.value);
					faceInput.value = f.name;
					sizeInput.value = f.height;
					scaleInput.value = f.scale;
					boldChk.checked = f.bold;
					italicChk.checked = f.italic;
					underChk.checked = f.underline;
					strikeChk.checked = f.strikeout;
				};
				const applyPopToField = () => {
					const next = serializeFontObj({
						name: faceInput.value,
						height: sizeInput.value,
						scale: scaleInput.value,
						bold: boldChk.checked,
						italic: italicChk.checked,
						underline: underChk.checked,
						strikeout: strikeChk.checked,
					});
					field.value = next;
					edit(row, line, next);
				};
				[faceInput, sizeInput, scaleInput].forEach((el) => el.addEventListener('input', applyPopToField));
				[boldChk, italicChk, underChk, strikeChk].forEach((el) => el.addEventListener('change', applyPopToField));
				field.addEventListener('input', () => {
					if (!pop.classList.contains('hidden')) { syncPopFromField(); }
					edit(row, line, field.value);
				});
				field.addEventListener('change', () => {
					syncPopFromField();
					edit(row, line, field.value);
				});
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					syncPopFromField();
					pop.classList.toggle('hidden');
				});
				pop.addEventListener('click', (ev) => ev.stopPropagation());
				pop.append(grid, flags);
				rowEd.append(field, btn);
				if (row.clearable !== false) {
					const clr = element('button', 'pp-event-btn', '×');
					clr.type = 'button';
					clr.title = 'Очистить';
					clr.addEventListener('click', (ev) => {
						ev.stopPropagation();
						field.value = '';
						syncPopFromField();
						edit(row, line, '');
					});
					rowEd.append(clr);
				}
				wrap.append(rowEd, pop);
				return wrap;
			}
			if (row.kind === 'format') {
				const wrap = element('div', 'pp-event-editor');
				const field = element('input');
				field.type = 'text';
				field.value = draftValue(row);
				field.placeholder = 'ЧЦ=15; ЧДЦ=2 / ДФ=dd.MM.yyyy';
				field.addEventListener('input', () => edit(row, line, field.value));
				field.addEventListener('change', () => edit(row, line, field.value));
				const preset = element('select', 'pp-format-select');
				preset.title = 'Шаблоны формата 1С';
				const presets = [
					{ label: 'Шаблон...', value: '' },
					{ label: 'Дата (дд.мм.гггг)', value: 'ДФ=dd.MM.yyyy' },
					{ label: 'Дата и время', value: "ДФ='dd.MM.yyyy HH:mm:ss'" },
					{ label: 'Сумма (2 знака)', value: 'ЧДЦ=2; ЧРД=.; ЧРГ= ' },
					{ label: 'Целое (без 0)', value: 'ЧДЦ=0; ЧН=' },
					{ label: 'Булево (Да/Нет)', value: 'БЛ=Нет; БИ=Да' },
				];
				for (const p of presets) {
					const o = element('option', null, p.label);
					o.value = p.value;
					preset.append(o);
				}
				preset.addEventListener('change', () => {
					if (!preset.value) { return; }
					field.value = preset.value;
					edit(row, line, preset.value);
					preset.value = '';
				});
				wrap.append(field, preset);
				if (row.clearable !== false) {
					const clr = element('button', 'pp-event-btn', '×');
					clr.type = 'button';
					clr.title = 'Очистить';
					clr.addEventListener('click', (ev) => {
						ev.stopPropagation();
						field.value = '';
						edit(row, line, '');
					});
					wrap.append(clr);
				}
				return wrap;
			}
			if (row.kind === 'type') {
				const wrap = element('div', 'pp-event-editor');
				const field = element('input');
				field.type = 'text';
				field.readOnly = true;
				field.value = row.value || 'Произвольный';
				wrap.append(field);
				const btn = element('button', 'pp-event-btn', '...');
				btn.type = 'button';
				btn.title = 'Редактировать тип данных';
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					if (row.typePayload) {
						openTypeEditorModal(row.typePayload);
					} else {
						vscode.postMessage({ type: 'palettePickerAction', key: row.key });
					}
				});
				wrap.append(btn);
				return wrap;
			}
			if (row.kind === 'picker' || (row.kind === 'reference' && row.pickerAction)) {
				const wrap = element('div', 'pp-event-editor');
				const field = element('input');
				field.type = 'text';
				field.readOnly = true;
				field.value = row.value || '';
				wrap.append(field);
				const btn = element('button', 'pp-event-btn', row.buttonLabel || '...');
				btn.type = 'button';
				btn.title = row.hint || row.label;
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					vscode.postMessage({ type: 'palettePickerAction', key: row.key });
				});
				wrap.append(btn);
				if (row.clearable) {
					const clr = element('button', 'pp-event-btn', '×');
					clr.type = 'button';
					clr.title = 'Очистить';
					clr.addEventListener('click', (ev) => {
						ev.stopPropagation();
						vscode.postMessage({ type: 'palettePickerAction', key: row.key + ':clear' });
					});
					wrap.append(clr);
				}
				return wrap;
			}
			if (row.kind === 'number') {
				const field = element('input');
				field.type = 'number';
				field.value = draftValue(row);
				field.addEventListener('input', () => edit(row, line, field.value));
				field.addEventListener('change', () => edit(row, line, field.value));
				return field;
			}
			const field = element('input');
			field.type = 'text';
			field.value = draftValue(row);
			field.addEventListener('input', () => edit(row, line, field.value));
			field.addEventListener('change', () => edit(row, line, field.value));
			return field;
		};

		const renderRow = (row) => {
			const line = element('div', 'pp-row'
				+ (selectedRowKey === row.key ? ' is-selected' : '')
				+ (draft.has(row.key) ? ' is-changed' : ''));
			line.dataset.rowKey = row.key;
			const labelBox = element('div', 'pp-row-label');
			labelBox.append(element('span', null, row.label));
			if (row.state) {
				const isObj = typeof row.state === 'object';
				const stateText = isObj
					? (row.state.label || '')
					: (row.state === 'extended' ? 'расш.' : row.state === 'borrowed' ? 'заимств.' : String(row.state));
				const isExt = isObj ? Boolean(row.state.changed) : row.state === 'extended';
				const stateEl = element('span', 'pp-row-state' + (isExt ? ' is-extended' : ''), stateText);
				if (isObj && row.state.hint) {
					stateEl.title = row.state.hint;
				}
				labelBox.append(stateEl);
			}
			line.append(labelBox);
			const valBox = element('div', 'pp-row-value');
			if (canEdit && !row.readonly) {
				valBox.append(buildEditor(row, line));
			} else if (row.kind === 'event' && row.value) {
				const wrap = element('div', 'pp-event-editor');
				wrap.append(element('span', null, row.value));
				const btn = element('button', 'pp-event-btn', '🔍');
				btn.type = 'button';
				btn.title = 'Открыть обработчик в модуле';
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					vscode.postMessage({ type: 'paletteEventAction', key: row.key, handler: row.value || '' });
				});
				wrap.append(btn);
				valBox.append(wrap);
			} else if (row.kind === 'commandName' && row.value && row.value.startsWith('Form.Command.')) {
				const wrap = element('div', 'pp-event-editor');
				wrap.append(element('span', null, row.value));
				const btn = element('button', 'pp-event-btn', '🔍');
				btn.type = 'button';
				btn.title = 'Перейти к обработчику команды';
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					vscode.postMessage({ type: 'openHandler', handler: row.value || '' });
				});
				wrap.append(btn);
				valBox.append(wrap);
			} else {
				valBox.textContent = displayText(row);
			}
			line.append(valBox);
			line.addEventListener('click', () => {
				selectedRowKey = row.key;
				for (const other of list.querySelectorAll('.pp-row.is-selected')) {
					other.classList.remove('is-selected');
				}
				line.classList.add('is-selected');
				showHint(row);
			});
			return line;
		};

		const render = () => {
			if (!list || !header) { return; }
			list.textContent = '';
			header.textContent = '';
			if (!currentState) {
				list.append(element('div', 'empty-note', 'Выберите элемент формы'));
				return;
			}
			header.append(element('div', 'pp-title', currentState.title));
			if (currentState.subtitle) {
				header.append(element('div', 'pp-subtitle', currentState.subtitle));
			}
			if (currentState.emptyText) {
				list.append(element('div', 'empty-note', currentState.emptyText));
				return;
			}
			if (currentState.banner && currentState.banner.text) {
				const banner = element('div', 'pp-banner' + (currentState.banner.severity === 'error' ? ' is-error' : ''));
				banner.append(element('div', null, currentState.banner.text));
				if (currentState.banner.actionLabel && currentState.banner.actionKey) {
					const btn = element('button', 'pp-banner-btn', currentState.banner.actionLabel);
					btn.type = 'button';
					btn.addEventListener('click', () => {
						vscode.postMessage({ type: 'palettePickerAction', key: currentState.banner.actionKey });
					});
					banner.append(btn);
				}
				list.append(banner);
			}
			const query = (search ? search.value : '').trim().toLowerCase();
			const matchesFilter = (row) => {
				if (propsFilterMode === 'events') { return row.kind === 'event'; }
				if (propsFilterMode === 'modified') {
					return draft.has(row.key) || (row.state && (typeof row.state === 'object' ? row.state.changed : row.state === 'extended'));
				}
				return true;
			};
			const matches = (row) => matchesFilter(row) && (!query || (row.label + ' ' + displayText(row)).toLowerCase().includes(query));
			if (alphabetical) {
				const rows = (currentState.groups || [])
					.flatMap((g) => g.rows)
					.filter(matches)
					.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
				if (rows.length === 0) {
					list.append(element('div', 'empty-note', 'Ничего не найдено'));
					return;
				}
				rows.forEach((r) => list.append(renderRow(r)));
				return;
			}
			let shown = 0;
			for (const g of currentState.groups || []) {
				const rows = g.rows.filter(matches);
				if (rows.length === 0) { continue; }
				shown += rows.length;
				const isCollapsed = !query && collapsedPropGroups.has(g.title);
				const titleRow = element('div', 'pp-group-title');
				titleRow.append(element('span', 'pp-group-toggle', isCollapsed ? '▸' : '▾'));
				titleRow.append(element('span', null, g.title));
				titleRow.addEventListener('click', () => {
					if (collapsedPropGroups.has(g.title)) {
						collapsedPropGroups.delete(g.title);
					} else {
						collapsedPropGroups.add(g.title);
					}
					render();
				});
				list.append(titleRow);
				if (!isCollapsed) {
					rows.forEach((r) => list.append(renderRow(r)));
				}
			}
			if (shown === 0) {
				list.append(element('div', 'empty-note', 'Ничего не найдено'));
			}
		};

		if (search) { search.addEventListener('input', render); }
		if (sortToggle) {
			sortToggle.addEventListener('click', () => {
				alphabetical = !alphabetical;
				sortToggle.classList.toggle('is-active', alphabetical);
				render();
			});
		}
		if (saveBtn) {
			saveBtn.addEventListener('click', () => {
				if (draft.size === 0) { return; }
				saveBtn.disabled = true;
				if (saveStatus) {
					saveStatus.classList.remove('is-error');
					saveStatus.textContent = 'Записываем...';
				}
				vscode.postMessage({ type: 'applyPaletteEdits', edits: Object.fromEntries(draft) });
			});
		}

		return (msg) => {
			if (msg.type === 'paletteState') {
				currentState = msg.state;
				canEdit = msg.editable === true;
				draft.clear();
				selectedRowKey = undefined;
				showHint(undefined);
				if (saveStatus) { saveStatus.textContent = ''; }
				syncSaveBar();
				render();
			} else if (msg.type === 'paletteRebuilt') {
				if (msg.state) { currentState = msg.state; }
				if (msg.edits && typeof msg.edits === 'object') {
					draft.clear();
					for (const [k, v] of Object.entries(msg.edits)) {
						draft.set(k, String(v));
					}
				}
				syncSaveBar();
				render();
			} else if (msg.type === 'paletteApplied') {
				if (msg.ok) {
					if (msg.state) { currentState = msg.state; }
					draft.clear();
					syncSaveBar();
					if (saveStatus) { saveStatus.textContent = 'Записано'; }
					render();
				} else {
					if (saveBtn) { saveBtn.disabled = draft.size === 0; }
					if (saveStatus) {
						saveStatus.classList.add('is-error');
						saveStatus.textContent = msg.error || 'Не удалось записать';
					}
				}
			} else if (msg.type === 'setDraftValue' && msg.key && currentState) {
				for (const g of currentState.groups || []) {
					const found = (g.rows || []).find((r) => r.key === msg.key);
					if (found) {
						if ((msg.value || '') === (found.value || '')) {
							draft.delete(found.key);
						} else {
							draft.set(found.key, msg.value || '');
						}
						render();
						syncSaveBar();
						break;
					}
				}
			} else if (msg.type === 'focusPaletteRow' && msg.key && list) {
				selectedRowKey = msg.key;
				let targetRowObj;
				for (const g of (currentState && currentState.groups) || []) {
					const found = (g.rows || []).find((r) => r.key === msg.key);
					if (found) {
						collapsedPropGroups.delete(g.title);
						targetRowObj = found;
						break;
					}
				}
				render();
				for (const rowEl of list.querySelectorAll('.pp-row')) {
					const match = rowEl.dataset.rowKey === msg.key;
					rowEl.classList.toggle('is-selected', match);
					if (match) {
						rowEl.scrollIntoView({ block: 'nearest' });
						const inputEl = rowEl.querySelector('input, select, textarea');
						if (inputEl && typeof inputEl.focus === 'function') {
							inputEl.focus();
							if (typeof inputEl.select === 'function') { inputEl.select(); }
						}
					}
				}
				if (targetRowObj) { showHint(targetRowObj); }
			} else if (msg.type === 'focusFirstKey' && Array.isArray(msg.keys) && currentState && list) {
				for (const candidateKey of msg.keys) {
					let matchedRow;
					for (const g of currentState.groups || []) {
						const found = (g.rows || []).find((r) => r.key === candidateKey && !r.readonly);
						if (found) {
							collapsedPropGroups.delete(g.title);
							matchedRow = found;
							break;
						}
					}
					if (matchedRow) {
						selectedRowKey = matchedRow.key;
						render();
						for (const rowEl of list.querySelectorAll('.pp-row')) {
							if (rowEl.dataset.rowKey === matchedRow.key) {
								rowEl.scrollIntoView({ block: 'nearest' });
								const inputEl = rowEl.querySelector('input, select, textarea');
								if (inputEl && typeof inputEl.focus === 'function') {
									inputEl.focus();
									if (typeof inputEl.select === 'function') { inputEl.select(); }
								}
								break;
							}
						}
						showHint(matchedRow);
						break;
					}
				}
			}
		};
	}

	function setUpTypeEditorModal() {
		const modal = document.getElementById('typeEditorModal');
		const closeBtn = document.getElementById('teCloseBtn');
		const cancelBtn = document.getElementById('teCancelBtn');
		const okBtn = document.getElementById('teOkBtn');
		const compositeBox = document.getElementById('teComposite');
		const searchInput = document.getElementById('teSearch');
		const searchClear = document.getElementById('teSearchClear');
		const treeHost = document.getElementById('teTree');
		const strBox = document.getElementById('teStrBox');
		const strLen = document.getElementById('teStrLen');
		const strFixed = document.getElementById('teStrFixed');
		const strUnlimited = document.getElementById('teStrUnlimited');
		const numBox = document.getElementById('teNumBox');
		const numPrec = document.getElementById('teNumPrec');
		const numScale = document.getElementById('teNumScale');
		const numNonNeg = document.getElementById('teNumNonNeg');
		const dateBox = document.getElementById('teDateBox');
		const dateFractions = document.getElementById('teDateFractions');

		let activePayload = null;
		let selectedTypes = new Set();
		const expandedCategories = new Set();
		let focusedType = '';

		const syncQualifiers = () => {
			const hasStr = selectedTypes.has('String');
			const hasNum = selectedTypes.has('Number');
			const hasDate = selectedTypes.has('Date');
			const activeKind = focusedType === 'Number' || focusedType === 'String' || focusedType === 'Date'
				? focusedType
				: hasStr ? 'String' : hasNum ? 'Number' : hasDate ? 'Date' : '';
			if (strBox) { strBox.classList.toggle('hidden', activeKind !== 'String'); }
			if (numBox) { numBox.classList.toggle('hidden', activeKind !== 'Number'); }
			if (dateBox) { dateBox.classList.toggle('hidden', activeKind !== 'Date'); }
		};

		const renderTypeTree = () => {
			if (!treeHost) { return; }
			treeHost.textContent = '';
			const query = (searchInput ? searchInput.value : '').trim().toLowerCase();

			const appendTypeRow = (item, depth) => {
				const checked = selectedTypes.has(item.value);
				const row = element('div', 'te-row' + (focusedType === item.value ? ' is-selected' : ''));
				row.style.paddingLeft = (10 + depth * 18) + 'px';
				if (depth === 0) {
					row.append(element('span', 'te-twisty', ''));
				}
				const chk = document.createElement('input');
				chk.type = 'checkbox';
				chk.checked = checked;
				chk.addEventListener('click', (ev) => ev.stopPropagation());
				chk.addEventListener('change', () => toggleType(item.value, chk.checked));
				row.append(chk);
				row.append(element('span', null, item.label));
				row.addEventListener('click', () => {
					focusedType = item.value;
					if (!(compositeBox && compositeBox.checked)) {
						selectedTypes = new Set([item.value]);
					}
					renderTypeTree();
					syncQualifiers();
				});
				treeHost.append(row);
			};

			const toggleType = (value, isChecked) => {
				if (compositeBox && compositeBox.checked) {
					if (isChecked) { selectedTypes.add(value); } else { selectedTypes.delete(value); }
				} else {
					selectedTypes = isChecked ? new Set([value]) : new Set();
				}
				focusedType = value;
				renderTypeTree();
				syncQualifiers();
			};

			if ((typeCatalog.primitives || []).length === 0 && (typeCatalog.categories || []).length === 0 && typeCatalogRequested) {
				treeHost.append(element('div', 'empty-note', 'Загрузка каталога типов...'));
				return;
			}

			for (const p of typeCatalog.primitives || []) {
				if (query && !p.label.toLowerCase().includes(query) && !p.value.toLowerCase().includes(query)) {
					continue;
				}
				appendTypeRow(p, 0);
			}

			for (const cat of typeCatalog.categories || []) {
				const matchingItems = (cat.items || []).filter((it) =>
					!query || it.label.toLowerCase().includes(query) || it.value.toLowerCase().includes(query) || cat.label.toLowerCase().includes(query)
				);
				if (matchingItems.length === 0) { continue; }
				const isExpanded = Boolean(query) || expandedCategories.has(cat.id);
				const catRow = element('div', 'te-row');
				catRow.style.paddingLeft = '10px';
				const twisty = element('span', 'te-twisty', isExpanded ? '▾' : '▸');
				catRow.append(twisty);
				const anyChildSelected = cat.items.some((it) => selectedTypes.has(it.value));
				const catChk = document.createElement('input');
				catChk.type = 'checkbox';
				catChk.checked = anyChildSelected && (cat.items.every((it) => selectedTypes.has(it.value)));
				catChk.indeterminate = anyChildSelected && !catChk.checked;
				catChk.addEventListener('click', (ev) => {
					ev.stopPropagation();
					expandedCategories.add(cat.id);
					renderTypeTree();
				});
				catRow.append(catChk);
				catRow.append(element('span', null, cat.label));
				catRow.addEventListener('click', () => {
					if (expandedCategories.has(cat.id)) {
						expandedCategories.delete(cat.id);
					} else {
						expandedCategories.add(cat.id);
					}
					renderTypeTree();
				});
				treeHost.append(catRow);
				if (isExpanded) {
					for (const item of matchingItems) {
						appendTypeRow(item, 1);
					}
				}
			}
		};

		const close = () => {
			hideModal(modal);
			activePayload = null;
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (searchInput) { searchInput.addEventListener('input', renderTypeTree); }
		if (searchClear && searchInput) {
			searchClear.addEventListener('click', () => {
				searchInput.value = '';
				renderTypeTree();
			});
		}
		if (compositeBox) {
			compositeBox.addEventListener('change', () => {
				if (!compositeBox.checked && selectedTypes.size > 1) {
					const first = focusedType && selectedTypes.has(focusedType) ? focusedType : [...selectedTypes][0];
					selectedTypes = first ? new Set([first]) : new Set();
					renderTypeTree();
					syncQualifiers();
				}
			});
		}
		if (strUnlimited && strLen) {
			strUnlimited.addEventListener('change', () => {
				strLen.disabled = strUnlimited.checked;
				if (strUnlimited.checked) {
					strLen.value = '0';
				} else if (Number(strLen.value) <= 0) {
					strLen.value = '10';
				}
			});
		}
		if (strLen && strUnlimited) {
			strLen.addEventListener('input', () => {
				strUnlimited.checked = Number(strLen.value) <= 0;
			});
		}
		if (okBtn) {
			okBtn.addEventListener('click', () => {
				if (!activePayload) { return; }
				const types = [...selectedTypes];
				const qualifiers = {};
				if (types.includes('String')) {
					const isUnlim = strUnlimited ? strUnlimited.checked : true;
					qualifiers.stringLength = isUnlim ? 0 : Math.max(1, Number(strLen ? strLen.value : 10) || 10);
					qualifiers.stringFixed = strFixed ? strFixed.value === 'true' : false;
				}
				if (types.includes('Number')) {
					qualifiers.numberPrecision = Math.max(1, Number(numPrec ? numPrec.value : 10) || 10);
					qualifiers.numberScale = Math.max(0, Number(numScale ? numScale.value : 0) || 0);
					qualifiers.numberNonNegative = numNonNeg ? numNonNeg.checked : false;
				}
				if (types.includes('Date')) {
					qualifiers.dateFractions = dateFractions ? dateFractions.value : 'Date';
				}
				vscode.postMessage({
					type: 'applyAttributeType',
					typePayload: {
						targetKind: activePayload.targetKind,
						attrName: activePayload.attrName,
						colName: activePayload.colName,
						itemName: activePayload.itemName,
						key: activePayload.key,
						types,
						qualifiers,
					},
				});
				close();
			});
		}

		refreshOpenTypeEditorModal = () => {
			if (!modal || modal.classList.contains('hidden')) { return; }
			renderTypeTree();
			syncQualifiers();
		};

		return (payload) => {
			activePayload = payload;
			if ((typeCatalog.categories || []).length === 0 && !typeCatalogRequested) {
				typeCatalogRequested = true;
				vscode.postMessage({ type: 'requestTypeCatalog' });
			}
			const rawTypes = Array.isArray(payload.types) ? payload.types : [];
			selectedTypes = new Set(rawTypes.map((t) => String(t).replace(/^cfg:/, '')).filter(Boolean));
			focusedType = [...selectedTypes][0] || '';
			if (compositeBox) { compositeBox.checked = selectedTypes.size > 1; }
			if (searchInput) { searchInput.value = ''; }
			expandedCategories.clear();
			for (const t of selectedTypes) {
				const dot = t.indexOf('.');
				if (dot > 0) { expandedCategories.add(t.slice(0, dot)); }
			}
			const q = payload.qualifiers || {};
			if (strLen) {
				const l = q.stringLength ?? 0;
				strLen.value = String(l);
				strLen.disabled = l <= 0;
				if (strUnlimited) { strUnlimited.checked = l <= 0; }
			}
			if (strFixed) { strFixed.value = q.stringFixed ? 'true' : 'false'; }
			if (numPrec) { numPrec.value = String(q.numberPrecision ?? 10); }
			if (numScale) { numScale.value = String(q.numberScale ?? 0); }
			if (numNonNeg) { numNonNeg.checked = Boolean(q.numberNonNegative); }
			if (dateFractions) { dateFractions.value = q.dateFractions || 'Date'; }

			renderTypeTree();
			syncQualifiers();
			showModal(modal);
		};
	}

	function hideContextMenu() {
		const menu = document.getElementById('contextMenu');
		if (menu) {
			menu.classList.add('hidden');
			menu.textContent = '';
		}
	}

	function showContextMenu(event, node) {
		event.preventDefault();
		event.stopPropagation();
		select(node.key);
		const menu = document.getElementById('contextMenu');
		if (!menu) {
			return;
		}
		menu.textContent = '';
		const addItem = (label, onClick) => {
			const btn = element('button', 'ctx-menu-item', label);
			btn.type = 'button';
			btn.setAttribute('role', 'menuitem');
			btn.addEventListener('click', (clickEvent) => {
				clickEvent.stopPropagation();
				hideContextMenu();
				onClick();
			});
			menu.append(btn);
		};
		addItem('Свойства', () => {
			vscode.postMessage({ type: 'openProperties', item: itemProperties(node.item) });
		});
		if (canEditAttributes) {
			addItem('Добавить элемент...', () => {
				addItemTypeModal.open(selectedContainerContext(node));
			});
			if (node.item.type === 'Table' && node.item.name) {
				addItem('Добавить колонки таблицы...', () => {
					vscode.postMessage({
						type: 'promptAddTableColumnsCheck',
						tableName: node.item.name,
						tableDataPath: node.item.dataPath || '',
						replaceExisting: false,
					});
				});
			}
		}
		if (node.item.type === 'Button') {
			const cmdRef = (node.item.properties && node.item.properties.CommandName) || '';
			if (cmdRef && cmdRef.startsWith('Form.Command.')) {
				addItem('Перейти к обработчику команды', () => {
					vscode.postMessage({ type: 'openHandler', handler: cmdRef });
				});
			}
		}
		addItem('Перейти к модулю', () => {
			const events = node.item.events || [];
			const handler = events.length > 0 ? events[0].handler : undefined;
			if (handler) {
				vscode.postMessage({ type: 'openHandler', handler });
			} else {
				vscode.postMessage({ type: 'openModule' });
			}
		});
		if (canEditAttributes && content.isExtensionForm && node.item.name && !isAuxNode(node)) {
			if (node.item.cfeState === 'adopted-modified') {
				addItem('Сбросить к базовой форме (CFE)', () => {
					vscode.postMessage({ type: 'cfeResetEntity', entityKind: 'item', name: node.item.name });
				});
			}
			if (node.item.cfeState === 'adopted-unchanged' || node.item.cfeState === 'adopted-modified') {
				addItem('Удалить из расширения (CFE)', () => {
					vscode.postMessage({ type: 'cfeUnadoptEntity', entityKind: 'item', name: node.item.name });
				});
			}
		}
		if (node.item.name) {
			addItem('Скопировать имя', () => {
				vscode.postMessage({ type: 'copyName', name: node.item.name || '' });
			});
		}
		menu.classList.remove('hidden');
		const rect = menu.getBoundingClientRect();
		const left = Math.max(6, Math.min(event.clientX, window.innerWidth - rect.width - 6));
		const top = Math.max(6, Math.min(event.clientY, window.innerHeight - rect.height - 6));
		menu.style.left = left + 'px';
		menu.style.top = top + 'px';
	}

	function setUpContextMenu() {
		document.addEventListener('click', hideContextMenu);
		document.addEventListener('keydown', (event) => {
			if (event.key === 'Escape' && !event.defaultPrevented) {
				hideContextMenu();
				if (openModalStack.length > 0) {
					hideModal(openModalStack[openModalStack.length - 1]);
					return;
				}
				for (const modalId of [
					'addTableColumnsModal',
					'addItemTypeModal',
					'keyFieldsModal',
					'queryBuilderModal',
					'mainTableModal',
					'dynamicListModal',
					'rolesAccessModal',
					'functionalOptionsModal',
					'dataPathModal',
					'typeEditorModal',
					'commandPickerModal',
					'picturePickerModal',
					'createHandlerModal',
					'conditionalAppearanceModal',
				]) {
					const el = document.getElementById(modalId);
					if (el && !el.classList.contains('hidden')) {
						hideModal(el);
						break;
					}
				}
			}
		});
		document.addEventListener('scroll', hideContextMenu, true);
		window.addEventListener('blur', hideContextMenu);
	}

	/**
	 * Пересчёт укладки при смене ширины просмотра.
	 *
	 * От ширины зависит, влезает ли группа «горизонтальная, если возможно» в строку, а ширину меняют
	 * и границы панелей, и само окно. Следим за шириной, а не за каждым событием: свои же правки
	 * укладки высоту меняют, ширину нет, поэтому пересчёт себя не вызывает.
	 */
	function watchPreviewWidth() {
		const host = document.getElementById('preview');
		if (!host || typeof ResizeObserver !== 'function') {
			return;
		}
		let known = 0;
		new ResizeObserver(() => {
			const width = Math.round(host.clientWidth);
			if (width === known) {
				return;
			}
			known = width;
			syncPreviewViewportLayout(host);
		}).observe(host);
	}

	/**
	 * Границы панелей тянутся мышью.
	 *
	 * Положение держим долями, а не пикселями: окно меняет размер, а раскладка должна оставаться
	 * такой же по виду. Запоминаем на форму, чтобы у списка и у элемента были свои пропорции.
	 */
	function setUpSplitters() {
		const layout = document.getElementById('layout');
		if (!layout) {
			return;
		}
		const key = SPLIT_STORAGE_KEY + (document.title || '');
		const saved = readSplit(key);
		if (saved.x) {
			layout.style.setProperty('--split-x', saved.x);
		}
		if (saved.y) {
			layout.style.setProperty('--split-y', saved.y);
		}
		if (saved.props) {
			layout.style.setProperty('--split-props', saved.props);
		}
		if (saved.studioDockW) {
			layout.style.setProperty('--studio-dock-w', saved.studioDockW);
		}
		drag(document.getElementById('splitV'), 'x');
		drag(document.getElementById('splitH'), 'y');
		const splitProps = document.getElementById('splitProps');
		if (splitProps) {
			splitProps.addEventListener('pointerdown', (event) => {
				event.preventDefault();
				splitProps.setPointerCapture(event.pointerId);
				splitProps.classList.add('is-dragging');
				const move = (moveEvent) => {
					const box = layout.getBoundingClientRect();
					const width = Math.min(480, Math.max(220, box.right - moveEvent.clientX));
					layout.style.setProperty('--split-props', Math.round(width) + 'px');
				};
				const up = () => {
					splitProps.classList.remove('is-dragging');
					window.removeEventListener('pointermove', move);
					window.removeEventListener('pointerup', up);
					writeSplit(key, {
						x: layout.style.getPropertyValue('--split-x'),
						y: layout.style.getPropertyValue('--split-y'),
						props: layout.style.getPropertyValue('--split-props'),
					});
				};
				window.addEventListener('pointermove', move);
				window.addEventListener('pointerup', up);
			});
		}

		function drag(handle, axis) {
			if (!handle) {
				return;
			}
			handle.addEventListener('pointerdown', (event) => {
				event.preventDefault();
				handle.setPointerCapture(event.pointerId);
				handle.classList.add('is-dragging');
				const grabbed = handle.getBoundingClientRect();
				// Место захвата внутри разделителя: без него граница прыгает под курсор при нажатии.
				const grab = axis === 'x' ? event.clientX - grabbed.left : event.clientY - grabbed.top;
				const thickness = axis === 'x' ? grabbed.width : grabbed.height;
				const move = (moveEvent) => {
					const box = layout.getBoundingClientRect();
					if (axis === 'x' && document.body.dataset.agyLayout === 'studio') {
						const railOffset = 52;
						const w = Math.min(520, Math.max(230, moveEvent.clientX - box.left - railOffset - grab));
						layout.style.setProperty('--studio-dock-w', Math.round(w) + 'px');
						return;
					}
					// Разделитель занимает своё место в раскладке, поэтому доли делят остаток.
					const whole = (axis === 'x' ? box.width : box.height) - thickness;
					const pointer = axis === 'x' ? moveEvent.clientX - box.left : moveEvent.clientY - box.top;
					const share = Math.min(0.85, Math.max(0.15, (pointer - grab) / whole));
					// Вторая доля остаётся 1fr, поэтому храним отношение первой ко второй, а не проценты.
					const value = (share / (1 - share)).toFixed(4) + 'fr';
					layout.style.setProperty(axis === 'x' ? '--split-x' : '--split-y', value);
				};
				const up = () => {
					handle.classList.remove('is-dragging');
					window.removeEventListener('pointermove', move);
					window.removeEventListener('pointerup', up);
					writeSplit(key, {
						x: layout.style.getPropertyValue('--split-x'),
						y: layout.style.getPropertyValue('--split-y'),
						studioDockW: layout.style.getPropertyValue('--studio-dock-w'),
					});
				};
				window.addEventListener('pointermove', move);
				window.addEventListener('pointerup', up);
			});
		}
	}

	/** Положение границ прошлого сеанса; недоступное хранилище просто означает раскладку по умолчанию. */
	function readSplit(key) {
		try {
			return JSON.parse(localStorage.getItem(key) || '{}');
		} catch (error) {
			return {};
		}
	}

	function writeSplit(key, value) {
		try {
			localStorage.setItem(key, JSON.stringify(value));
		} catch (error) {
			// Хранилище может быть недоступно: раскладка просто не запомнится.
		}
	}

	function setUpDataPathModal() {
		const modal = document.getElementById('dataPathModal');
		const closeBtn = document.getElementById('dpCloseBtn');
		const cancelBtn = document.getElementById('dpCancelBtn');
		const clearBtn = document.getElementById('dpClearBtn');
		const okBtn = document.getElementById('dpOkBtn');
		const searchInput = document.getElementById('dpSearch');
		const searchClear = document.getElementById('dpSearchClear');
		const treeHost = document.getElementById('dpTree');

		let activeKey = 'DataPath';
		let selectedPath = '';
		const expandedNodes = new Set();

		const close = () => {
			hideModal(modal);
		};

		const applyChoice = (value) => {
			close();
			const selectedNode = state.selected && state.selected !== '__form__' ? findNode(tree, state.selected) : null;
			const isTableDataPath = activeKey === 'DataPath' && selectedNode && selectedNode.item && selectedNode.item.type === 'Table';
			const prevVal = selectedNode && selectedNode.item ? String(selectedNode.item.dataPath || '').trim() : '';
			handlePaletteMessage({ type: 'setDraftValue', key: activeKey, value: value });
			if (isTableDataPath && String(value || '').trim() && String(value || '').trim() !== prevVal) {
				const saveBtnEl = document.getElementById('propsSaveBtn');
				if (saveBtnEl && !saveBtnEl.disabled) {
					saveBtnEl.click();
				}
			}
		};

		const nodeChildren = (node) => {
			if (Array.isArray(node.children) && node.children.length > 0) {
				return node.children;
			}
			if (node.refType && refChildrenCache.has(node.refType)) {
				return refChildrenCache.get(node.refType) || [];
			}
			return [];
		};

		const matchesNode = (node, fullPath, q) => {
			if (!q) { return true; }
			const text = (String(node.displayName || node.name) + ' ' + fullPath + ' ' + formatDisplayType(node.type || '')).toLowerCase();
			if (text.includes(q)) { return true; }
			return nodeChildren(node).some((c) => matchesNode(c, fullPath + '.' + c.name, q));
		};

		const renderTree = () => {
			if (!treeHost) { return; }
			treeHost.textContent = '';
			const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
			const attrs = content.attributes || [];
			if (attrs.length === 0) {
				treeHost.append(element('div', 'empty-note', 'Реквизиты формы отсутствуют'));
				return;
			}

			const appendChildNode = (node, fullPath, depth) => {
				if (!matchesNode(node, fullPath, q)) { return; }
				const children = nodeChildren(node);
				const canExpand = children.length > 0 || Boolean(node.expandable && node.refType);
				const isExpanded = Boolean(q) || expandedNodes.has(fullPath);

				const row = element('div', 'te-row' + (selectedPath === fullPath ? ' is-selected' : ''));
				row.style.paddingLeft = (6 + depth * 16) + 'px';
				if (canExpand) {
					const tw = element('button', 'te-twisty', isExpanded ? '▾' : '▸');
					tw.type = 'button';
					tw.addEventListener('click', (ev) => {
						ev.stopPropagation();
						if (expandedNodes.has(fullPath)) {
							expandedNodes.delete(fullPath);
						} else {
							expandedNodes.add(fullPath);
							if (children.length === 0 && node.refType) {
								vscode.postMessage({ type: 'expandAttributeType', nodeKey: 'dp.' + fullPath, refType: node.refType });
							}
						}
						renderTree();
					});
					row.append(tw);
				} else {
					row.append(element('span', 'te-twisty-spacer', ''));
				}
				row.append(element('span', 'te-label', String(node.displayName || node.name)));
				const tLabel = node.type ? formatDisplayType(node.type) : '';
				if (tLabel) {
					row.append(element('span', 'data-note', tLabel));
				}
				row.addEventListener('click', () => {
					selectedPath = fullPath;
					renderTree();
				});
				row.addEventListener('dblclick', () => {
					selectedPath = fullPath;
					applyChoice(fullPath);
				});
				treeHost.append(row);

				if (children.length > 0 && isExpanded) {
					for (const child of children) {
						appendChildNode(child, fullPath + '.' + child.name, depth + 1);
					}
				}
			};

			for (const attr of attrs) {
				const attrName = attr.name || '';
				if (!attrName) { continue; }
				const ownerChildren = ownerAttributeTree[attrName] || [];
				const colChildren = (attr.columns || []).map((c) => ({
					name: c.name || '',
					displayName: c.name || '',
					type: (c.type && c.type.types && c.type.types[0]) || '',
					kind: 'attribute',
				}));
				const mergedChildren = [...ownerChildren, ...colChildren];
				const rootNode = {
					name: attrName,
					displayName: attrName,
					type: typeText(attr.type),
					children: mergedChildren,
				};
				if (!matchesNode(rootNode, attrName, q)) { continue; }
				const hasChildren = mergedChildren.length > 0;
				const isExpanded = Boolean(q) || expandedNodes.has(attrName) || (attr.main && !expandedNodes.has('__collapsed_' + attrName));
				const row = element('div', 'te-row' + (selectedPath === attrName ? ' is-selected' : ''));
				row.style.paddingLeft = '6px';
				if (hasChildren) {
					const tw = element('button', 'te-twisty', isExpanded ? '▾' : '▸');
					tw.type = 'button';
					tw.addEventListener('click', (ev) => {
						ev.stopPropagation();
						if (isExpanded) {
							expandedNodes.delete(attrName);
							if (attr.main) { expandedNodes.add('__collapsed_' + attrName); }
						} else {
							expandedNodes.add(attrName);
							expandedNodes.delete('__collapsed_' + attrName);
						}
						renderTree();
					});
					row.append(tw);
				} else {
					row.append(element('span', 'te-twisty-spacer', ''));
				}
				row.append(element('span', 'te-label', attrName));
				const rootType = typeText(attr.type);
				if (rootType) {
					row.append(element('span', 'data-note', rootType));
				}
				row.addEventListener('click', () => {
					selectedPath = attrName;
					renderTree();
				});
				row.addEventListener('dblclick', () => {
					selectedPath = attrName;
					applyChoice(attrName);
				});
				treeHost.append(row);

				if (hasChildren && isExpanded) {
					for (const child of mergedChildren) {
						appendChildNode(child, attrName + '.' + child.name, 1);
					}
				}
			}
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (clearBtn) { clearBtn.addEventListener('click', () => applyChoice('')); }
		if (okBtn) { okBtn.addEventListener('click', () => applyChoice(selectedPath)); }
		if (searchInput) { searchInput.addEventListener('input', renderTree); }
		if (searchClear && searchInput) {
			searchClear.addEventListener('click', () => { searchInput.value = ''; renderTree(); });
		}
		if (modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}

		return {
			open: (payload) => {
				activeKey = (payload && payload.key) || 'DataPath';
				selectedPath = (payload && payload.currentValue) || '';
				if (selectedPath && selectedPath.includes('.')) {
					const parts = selectedPath.split('.');
					let acc = '';
					for (let i = 0; i + 1 < parts.length; i += 1) {
						acc = acc ? (acc + '.' + parts[i]) : parts[i];
						expandedNodes.add(acc);
					}
				}
				if (searchInput) { searchInput.value = ''; }
				renderTree();
				showModal(modal);
			},
			refreshIfOpen: () => {
				if (modal && !modal.classList.contains('hidden')) {
					renderTree();
				}
			},
		};
	}

	const MAIN_TABLE_RU_PREFIX = {
		Catalog: 'Справочник',
		Document: 'Документ',
		InformationRegister: 'РегистрСведений',
		AccumulationRegister: 'РегистрНакопления',
		AccountingRegister: 'РегистрБухгалтерии',
		CalculationRegister: 'РегистрРасчета',
		ChartOfCharacteristicTypes: 'ПланВидовХарактеристик',
		ChartOfAccounts: 'ПланСчетов',
		ChartOfCalculationTypes: 'ПланВидовРасчета',
		BusinessProcess: 'БизнесПроцесс',
		Task: 'Задача',
		ExchangePlan: 'ПланОбмена',
		DocumentJournal: 'ЖурналДокументов',
		FilterCriterion: 'КритерийОтбора',
		Enum: 'Перечисление',
	};

	function formatMainTableRu(raw) {
		const cleaned = String(raw || '').trim().replace(/^cfg:/, '');
		if (!cleaned) { return ''; }
		const parts = cleaned.split('.');
		if (parts.length < 2) { return cleaned; }
		const ru = MAIN_TABLE_RU_PREFIX[parts[0]];
		return ru ? [ru, ...parts.slice(1)].join('.') : cleaned;
	}

	function setUpMainTableModal() {
		const modal = document.getElementById('mainTableModal');
		const closeBtn = document.getElementById('mtCloseBtn');
		const cancelBtn = document.getElementById('mtCancelBtn');
		const clearBtn = document.getElementById('mtClearBtn');
		const okBtn = document.getElementById('mtOkBtn');
		const searchInput = document.getElementById('mtSearch');
		const searchClear = document.getElementById('mtSearchClear');
		const treeHost = document.getElementById('mtTree');

		let catalog = [];
		let activeAttrName = '';
		let selectedTable = '';
		let onPickedCallback = null;
		const expandedGroups = new Set();
		const expandedObjs = new Set();

		const close = () => {
			hideModal(modal);
			onPickedCallback = null;
		};

		const apply = (val) => {
			const cb = onPickedCallback;
			const targetAttr = activeAttrName;
			close();
			if (cb) {
				cb(val);
			} else if (targetAttr) {
				vscode.postMessage({ type: 'applyMainTable', attrName: targetAttr, mainTable: val });
			}
		};

		const render = () => {
			if (!treeHost) { return; }
			treeHost.textContent = '';
			const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
			if (!catalog || catalog.length === 0) {
				treeHost.append(element('div', 'empty-note', 'Загрузка списка таблиц...'));
				return;
			}
			let totalShown = 0;
			for (const grp of catalog) {
				const matchingObjs = [];
				for (const item of grp.items || []) {
					const objMatches = !q
						|| item.name.toLowerCase().includes(q)
						|| item.synonym.toLowerCase().includes(q)
						|| item.ruLabel.toLowerCase().includes(q)
						|| grp.label.toLowerCase().includes(q);
					const matchingTs = (item.tabularSections || []).filter((ts) =>
						!q || ts.name.toLowerCase().includes(q) || ts.synonym.toLowerCase().includes(q) || ts.ruLabel.toLowerCase().includes(q)
					);
					if (objMatches || matchingTs.length > 0) {
						matchingObjs.push({ item, matchingTs: objMatches ? (item.tabularSections || []) : matchingTs });
					}
				}
				if (matchingObjs.length === 0) { continue; }
				totalShown += matchingObjs.length;
				const gExpanded = Boolean(q) || expandedGroups.has(grp.id);
				const gRow = element('div', 'te-row');
				gRow.style.paddingLeft = '6px';
				gRow.append(element('span', 'te-twisty', gExpanded ? '▾' : '▸'));
				gRow.append(element('span', 'te-label', grp.label));
				gRow.append(element('span', 'data-note', String(matchingObjs.length)));
				gRow.addEventListener('click', () => {
					if (expandedGroups.has(grp.id)) { expandedGroups.delete(grp.id); } else { expandedGroups.add(grp.id); }
					render();
				});
				treeHost.append(gRow);
				if (!gExpanded) { continue; }

				for (const entry of matchingObjs) {
					const it = entry.item;
					const hasTs = entry.matchingTs.length > 0;
					const oExpanded = Boolean(q) || expandedObjs.has(it.value);
					const row = element('div', 'te-row' + (selectedTable === it.value ? ' is-selected' : ''));
					row.style.paddingLeft = '22px';
					if (hasTs) {
						const tw = element('button', 'te-twisty', oExpanded ? '▾' : '▸');
						tw.type = 'button';
						tw.addEventListener('click', (ev) => {
							ev.stopPropagation();
							if (expandedObjs.has(it.value)) { expandedObjs.delete(it.value); } else { expandedObjs.add(it.value); }
							render();
						});
						row.append(tw);
					} else {
						row.append(element('span', 'te-twisty', ''));
					}
					row.append(element('span', 'te-label', it.name));
					if (it.synonym && it.synonym !== it.name) {
						row.append(element('span', 'data-note', it.synonym));
					}
					row.addEventListener('click', () => { selectedTable = it.value; render(); });
					row.addEventListener('dblclick', () => { selectedTable = it.value; apply(it.value); });
					treeHost.append(row);

					if (hasTs && oExpanded) {
						for (const ts of entry.matchingTs) {
							const tsRow = element('div', 'te-row' + (selectedTable === ts.value ? ' is-selected' : ''));
							tsRow.style.paddingLeft = '42px';
							tsRow.append(element('span', 'te-twisty', ''));
							tsRow.append(element('span', 'te-label', ts.name));
							tsRow.append(element('span', 'data-note', 'Табличная часть'));
							tsRow.addEventListener('click', () => { selectedTable = ts.value; render(); });
							tsRow.addEventListener('dblclick', () => { selectedTable = ts.value; apply(ts.value); });
							treeHost.append(tsRow);
						}
					}
				}
			}
			if (totalShown === 0) {
				treeHost.append(element('div', 'empty-note', 'Таблицы не найдены'));
			}
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (clearBtn) { clearBtn.addEventListener('click', () => apply('')); }
		if (okBtn) { okBtn.addEventListener('click', () => apply(selectedTable)); }
		if (searchInput) { searchInput.addEventListener('input', render); }
		if (searchClear && searchInput) {
			searchClear.addEventListener('click', () => { searchInput.value = ''; render(); });
		}
		if (modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}

		return {
			open: (payload) => {
				activeAttrName = (payload && payload.attrName) || '';
				selectedTable = (payload && payload.currentMainTable) || '';
				onPickedCallback = (payload && payload.onPicked) || null;
				if (Array.isArray(payload && payload.catalog) && payload.catalog.length > 0) {
					catalog = payload.catalog;
				} else if (catalog.length === 0) {
					vscode.postMessage({ type: 'loadMainTableCatalog' });
				}
				expandedGroups.clear();
				expandedObjs.clear();
				if (selectedTable && selectedTable.includes('.')) {
					const parts = selectedTable.split('.');
					expandedGroups.add(parts[0]);
					if (parts.length >= 3) {
						expandedObjs.add(parts[0] + '.' + parts[1]);
					}
				}
				if (searchInput) { searchInput.value = ''; }
				render();
				showModal(modal);
			},
			setCatalog: (nextCatalog) => {
				catalog = Array.isArray(nextCatalog) ? nextCatalog : [];
				if (modal && !modal.classList.contains('hidden')) {
					render();
				}
			},
		};
	}

	function setUpAddItemTypeModal() {
		const modal = document.getElementById('addItemTypeModal');
		const closeBtn = document.getElementById('aitCloseBtn');
		const cancelBtn = document.getElementById('aitCancelBtn');
		const okBtn = document.getElementById('aitOkBtn');
		const searchInput = document.getElementById('aitSearch');
		const searchClear = document.getElementById('aitSearchClear');
		const listHost = document.getElementById('aitList');
		const hintEl = document.getElementById('aitParentHint');
		const additionBox = document.getElementById('aitAdditionBox');
		const additionTypeSelect = document.getElementById('aitAdditionType');

		let available = [];
		let filtered = [];
		let selectedKind = '';
		let activePlacement = {};

		const close = () => {
			hideModal(modal);
		};

		const confirm = () => {
			if (!selectedKind) { return; }
			const kind = selectedKind;
			const placement = activePlacement || {};
			const additionType = kind === 'Addition' && additionTypeSelect ? additionTypeSelect.value : undefined;
			close();
			const msg = Object.assign({ type: 'addFormItem', kind: kind }, placement);
			if (additionType) {
				msg.additionType = additionType;
			}
			vscode.postMessage(msg);
		};

		const render = () => {
			if (!listHost) { return; }
			const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
			filtered = available.filter((opt) => !q || opt.label.toLowerCase().includes(q));
			if (!filtered.some((o) => o.kind === selectedKind)) {
				selectedKind = filtered[0] ? filtered[0].kind : '';
			}
			if (additionBox) {
				additionBox.classList.toggle('hidden', selectedKind !== 'Addition');
			}
			listHost.textContent = '';
			if (filtered.length === 0) {
				listHost.append(element('div', 'empty-note', 'Подходящих типов нет'));
				if (okBtn) { okBtn.disabled = true; }
				return;
			}
			if (okBtn) { okBtn.disabled = false; }
			for (const opt of filtered) {
				const row = element('div', 'ait-item' + (opt.kind === selectedKind ? ' is-selected' : ''), opt.label);
				row.setAttribute('role', 'option');
				row.setAttribute('aria-selected', opt.kind === selectedKind ? 'true' : 'false');
				row.addEventListener('click', () => {
					selectedKind = opt.kind;
					render();
				});
				row.addEventListener('dblclick', () => {
					selectedKind = opt.kind;
					confirm();
				});
				listHost.append(row);
			}
		};

		const moveSel = (delta) => {
			if (filtered.length === 0) { return; }
			const idx = Math.max(0, filtered.findIndex((o) => o.kind === selectedKind));
			const nextIdx = Math.max(0, Math.min(filtered.length - 1, idx + delta));
			selectedKind = filtered[nextIdx].kind;
			render();
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (okBtn) { okBtn.addEventListener('click', confirm); }
		if (searchInput) {
			searchInput.addEventListener('input', render);
			searchInput.addEventListener('keydown', (ev) => {
				if (ev.key === 'ArrowDown') { ev.preventDefault(); moveSel(1); }
				else if (ev.key === 'ArrowUp') { ev.preventDefault(); moveSel(-1); }
				else if (ev.key === 'Enter') { ev.preventDefault(); confirm(); }
			});
		}
		if (searchClear && searchInput) {
			searchClear.addEventListener('click', () => { searchInput.value = ''; render(); searchInput.focus(); });
		}
		if (listHost) {
			listHost.addEventListener('keydown', (ev) => {
				if (ev.key === 'ArrowDown') { ev.preventDefault(); moveSel(1); }
				else if (ev.key === 'ArrowUp') { ev.preventDefault(); moveSel(-1); }
				else if (ev.key === 'Enter') { ev.preventDefault(); confirm(); }
			});
		}
		if (modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}

		return {
			open: (ctx) => {
				const c = ctx || {};
				available = getAllowedChildKinds(c.containerType || 'Form');
				activePlacement = c.placement || {};
				selectedKind = available.some((o) => o.kind === 'Field')
					? 'Field'
					: (available[0] ? available[0].kind : '');
				if (searchInput) { searchInput.value = ''; }
				if (hintEl) {
					hintEl.textContent = 'Контейнер: ' + (c.containerLabel || 'Форма');
				}
				render();
				showModal(modal);
				if (searchInput) { setTimeout(() => searchInput.focus(), 10); }
			},
		};
	}

	function setUpAddTableColumnsModal() {
		const modal = document.getElementById('addTableColumnsModal');
		const closeBtn = document.getElementById('atcCloseBtn');
		const yesBtn = document.getElementById('atcYesBtn');
		const noBtn = document.getElementById('atcNoBtn');
		const msgEl = document.getElementById('atcMessage');
		const hintEl = document.getElementById('atcHint');

		let activePayload = null;

		const close = () => {
			hideModal(modal);
			activePayload = null;
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (noBtn) { noBtn.addEventListener('click', close); }
		if (yesBtn) {
			yesBtn.addEventListener('click', () => {
				if (!activePayload) { close(); return; }
				const p = activePayload;
				close();
				vscode.postMessage({
					type: 'addTableColumns',
					tableName: p.tableName,
					tableDataPath: p.dataPath,
					replaceExisting: Boolean(p.replaceExisting),
				});
			});
		}
		if (modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}

		return {
			open: (payload) => {
				activePayload = payload || null;
				if (!activePayload) { return; }
				const nameLabel = activePayload.sourceLabel || activePayload.dataPath || activePayload.tableName || 'Таблица';
				if (msgEl) {
					msgEl.textContent = `Добавить колонки таблицы '${nameLabel}'?`;
				}
				if (hintEl) {
					hintEl.textContent = activePayload.columnCount
						? `Доступно колонок / полей для добавления: ${activePayload.columnCount}`
						: '';
				}
				showModal(modal);
				if (yesBtn) { setTimeout(() => yesBtn.focus(), 10); }
			},
		};
	}

	function setUpKeyFieldsModal() {
		const modal = document.getElementById('keyFieldsModal');
		const closeBtn = document.getElementById('kfCloseBtn');
		const cancelBtn = document.getElementById('kfCancelBtn');
		const okBtn = document.getElementById('kfOkBtn');
		const searchInput = document.getElementById('kfSearch');
		const searchClear = document.getElementById('kfSearchClear');
		const listHost = document.getElementById('kfList');

		let candidates = [];
		const selectedSet = new Set();
		let onPicked = null;

		const close = () => {
			hideModal(modal);
			onPicked = null;
		};

		const render = () => {
			if (!listHost) { return; }
			listHost.textContent = '';
			const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
			const filtered = candidates.filter((c) => !q || c.toLowerCase().includes(q));
			if (filtered.length === 0) {
				listHost.append(element('div', 'empty-note', 'Поля не найдены'));
				return;
			}
			for (const name of filtered) {
				const row = element('div', 'te-row');
				const chk = document.createElement('input');
				chk.type = 'checkbox';
				chk.checked = selectedSet.has(name);
				chk.addEventListener('change', () => {
					if (chk.checked) { selectedSet.add(name); } else { selectedSet.delete(name); }
				});
				row.append(chk);
				row.append(element('span', 'te-label', name));
				row.addEventListener('click', (ev) => {
					if (ev.target !== chk) {
						chk.checked = !chk.checked;
						if (chk.checked) { selectedSet.add(name); } else { selectedSet.delete(name); }
					}
				});
				listHost.append(row);
			}
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (searchInput) { searchInput.addEventListener('input', render); }
		if (searchClear && searchInput) {
			searchClear.addEventListener('click', () => { searchInput.value = ''; render(); });
		}
		if (okBtn) {
			okBtn.addEventListener('click', () => {
				const cb = onPicked;
				const picked = [...selectedSet];
				close();
				if (cb) { cb(picked); }
			});
		}
		if (modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}

		return {
			open: (opts) => {
				const o = opts || {};
				candidates = Array.isArray(o.candidates) ? o.candidates : [];
				selectedSet.clear();
				for (const item of o.selected || []) {
					if (item) {
						selectedSet.add(item);
						if (!candidates.includes(item)) { candidates.push(item); }
					}
				}
				onPicked = o.onPicked || null;
				if (searchInput) { searchInput.value = ''; }
				render();
				showModal(modal);
			},
		};
	}

	function extractTopLevelQueryFields(queryText) {
		const text = String(queryText || '').trim();
		if (!text) { return []; }
		const selMatch = text.match(/(?:^|\s)(?:ВЫБРАТЬ|SELECT)\s+(?:(?:РАЗЛИЧНЫЕ|DISTINCT|РАЗРЕШЕННЫЕ|ALLOWED)\s+)*(?:(?:ПЕРВЫЕ|TOP)\s+\d+\s+)?([\s\S]*?)(?:\s+(?:ИЗ|FROM)\s+|$)/i);
		if (!selMatch || !selMatch[1]) { return []; }
		const rawBody = selMatch[1].trim();
		const parts = [];
		let cur = '';
		let depth = 0;
		let inStr = false;
		for (let i = 0; i < rawBody.length; i += 1) {
			const ch = rawBody[i];
			if (ch === '"') {
				if (inStr && rawBody[i + 1] === '"') {
					cur += '""';
					i += 1;
					continue;
				}
				inStr = !inStr;
			} else if (!inStr) {
				if (ch === '(') { depth += 1; }
				else if (ch === ')' && depth > 0) { depth -= 1; }
				else if (ch === ',' && depth === 0) {
					if (cur.trim()) { parts.push(cur.trim()); }
					cur = '';
					continue;
				}
			}
			cur += ch;
		}
		if (cur.trim()) { parts.push(cur.trim()); }
		const out = [];
		for (const expr of parts) {
			const asMatch = expr.match(/([\s\S]+?)\s+(?:КАК|AS)\s+([А-Яа-яЁёA-Za-z_][А-Яа-яЁёA-Za-z0-9_]*)$/i);
			if (asMatch) {
				out.push({ dataPath: asMatch[2], field: asMatch[2] });
				continue;
			}
			const clean = expr.replace(/^\(|\)$/g, '').trim();
			if (clean === '*' || clean.endsWith('.*')) {
				continue;
			}
			const segs = clean.split('.').filter(Boolean);
			const fieldName = segs.length > 0 ? segs[segs.length - 1] : clean;
			if (/^[А-Яа-яЁёA-Za-z_][А-Яа-яЁёA-Za-z0-9_]*$/.test(fieldName)) {
				out.push({ dataPath: fieldName, field: fieldName });
			}
		}
		return out;
	}

	function extractParamsFromQueryText(queryText) {
		const re = /&([А-Яа-яЁёA-Za-z_][А-Яа-яЁёA-Za-z0-9_]*)/g;
		const seen = new Set();
		const res = [];
		let m;
		while ((m = re.exec(String(queryText || ''))) !== null) {
			if (!seen.has(m[1])) {
				seen.add(m[1]);
				res.push(m[1]);
			}
		}
		return res;
	}

	function setUpQueryBuilderModal() {
		return window.createQueryBuilderController({
			vscode: vscode,
			element: element,
			showModal: showModal,
			hideModal: hideModal,
			isStandalone: false,
			supportsBatches: true,
			isDcsMode: false,
			qlFunctions: Array.isArray(data.qlFunctions) ? data.qlFunctions : [],
			onOpenInTab: (payload) => {
				vscode.postMessage({
					type: 'openQueryBuilderInTab',
					attrName: (payload && payload.attrName) || '',
					queryText: (payload && payload.queryText) || '',
					payload: Object.assign({ isDcsMode: false }, payload || {}),
				});
			},
		});
	}

	function setUpDynamicListModal(mainTableModal, keyFieldsModal, queryBuilderModal) {
		const modal = document.getElementById('dynamicListModal');
		const titleEl = document.getElementById('dlModalTitle');
		const closeBtn = document.getElementById('dlModalCloseBtn');
		const cancelBtn = document.getElementById('dlModalCancelBtn');
		const okBtn = document.getElementById('dlModalOkBtn');
		const errorBox = document.getElementById('dlModalError');
		const tabsWrap = document.getElementById('dlModalTabs');
		const tabPanels = {
			query: document.getElementById('dlTabQuery'),
			calcFields: document.getElementById('dlTabCalcFields'),
			params: document.getElementById('dlTabParams'),
			settings: document.getElementById('dlTabSettings'),
		};

		const fieldAddBtn = document.getElementById('dlFieldAddBtn');
		const fieldRefreshBtn = document.getElementById('dlFieldRefreshBtn');
		const fieldDelBtn = document.getElementById('dlFieldDelBtn');
		const fieldsBody = document.getElementById('dlFieldsBody');
		const generateBtn = document.getElementById('dlModalGenerateQueryBtn');
		const openQbBtn = document.getElementById('dlOpenQueryBuilderBtn');
		const queryTextarea = document.getElementById('dlModalQueryText');

		const mainTableSelect = document.getElementById('dlModalMainTableSelect');
		const mainTableBtn = document.getElementById('dlModalMainTableBtn');
		const mainTableClearBtn = document.getElementById('dlModalMainTableClearBtn');
		const keyTypeSelect = document.getElementById('dlModalKeyType');
		const keyFieldInput = document.getElementById('dlModalKeyField');
		const keyFieldsBtn = document.getElementById('dlModalKeyFieldsBtn');
		const keyFieldsClearBtn = document.getElementById('dlModalKeyFieldsClearBtn');
		const dynamicDataRead = document.getElementById('dlModalDynamicDataRead');
		const autoFill = document.getElementById('dlModalAutoFill');

		const calcAddBtn = document.getElementById('dlCalcAddBtn');
		const calcDelBtn = document.getElementById('dlCalcDelBtn');
		const calcFieldsBody = document.getElementById('dlCalcFieldsBody');
		const paramAddBtn = document.getElementById('dlParamAddBtn');
		const paramExtractBtn = document.getElementById('dlParamExtractBtn');
		const paramDelBtn = document.getElementById('dlParamDelBtn');
		const paramsBody = document.getElementById('dlParamsBody');
		const customQueryCheck = document.getElementById('dlModalCustomQuery');
		const getInvisibleCheck = document.getElementById('dlModalGetInvisible');
		const autoSaveCheck = document.getElementById('dlModalAutoSave');
		const settingsSummary = document.getElementById('dlSettingsSummary');
		const dlSubTabs = document.getElementById('dlSubTabs');
		const dlSubTabContent = document.getElementById('dlSubTabContent');

		let activeAttrName = '';
		let currentMainTable = '';
		let sourceTables = [];
		let dlFields = [];
		let dlCalcFields = [];
		let dlParams = [];
		let dlAvailFields = [];
		let workingListSettings = { selection: { items: [] }, items: [] };
		let activeDlSubTab = 'filter';
		let selFieldIdx = -1;
		let selCalcIdx = -1;
		let selParamIdx = -1;

		const getDlFieldCandidates = () => {
			const seen = new Set();
			const out = [];
			const add = (name, label) => {
				const clean = String(name || '').trim();
				if (!clean || seen.has(clean)) { return; }
				seen.add(clean);
				out.push({ name: clean, label: label ? `${label} (${clean})` : clean });
			};
			for (const f of dlFields) { add(f.dataPath || f.field, f.title); }
			for (const f of dlAvailFields) { add(f.name, f.title); }
			return out;
		};

		const renderDlSubTab = () => {
			if (!dlSubTabContent) { return; }
			if (dlSubTabs) {
				for (const btn of dlSubTabs.querySelectorAll('.dl-subtab-btn')) {
					btn.classList.toggle('is-active', btn.dataset.dlSubtab === activeDlSubTab);
				}
			}
			dlSubTabContent.textContent = '';
			const fieldCands = getDlFieldCandidates();
			if (activeDlSubTab === 'filter') {
				if (!workingListSettings.filter) {
					workingListSettings.filter = { items: [] };
				}
				renderDcsFilterEditor(dlSubTabContent, workingListSettings.filter, fieldCands, () => {});
			} else if (activeDlSubTab === 'order') {
				if (!workingListSettings.order) {
					workingListSettings.order = { items: [] };
				}
				const bar = element('div', 'ca-filter-toolbar');
				const addBtn = element('button', 'data-tool-btn', '+ Добавить сортировку');
				addBtn.type = 'button';
				addBtn.addEventListener('click', () => {
					workingListSettings.order.items.push({
						field: (fieldCands[0] && fieldCands[0].name) || 'Ref',
						orderType: 'Asc',
					});
					renderDlSubTab();
				});
				bar.append(addBtn);
				dlSubTabContent.append(bar);
				const items = workingListSettings.order.items || [];
				if (items.length === 0) {
					dlSubTabContent.append(element('div', 'empty-note', 'Элементы сортировки отсутствуют'));
				}
				items.forEach((ord, idx) => {
					const row = element('div', 'dl-sub-row');
					const useChk = document.createElement('input');
					useChk.type = 'checkbox';
					useChk.checked = ord.use !== false;
					useChk.addEventListener('change', () => {
						if (useChk.checked) { delete ord.use; } else { ord.use = false; }
					});
					const fInp = element('input');
					fInp.type = 'text';
					fInp.value = ord.field || '';
					fInp.placeholder = 'Поле...';
					fInp.addEventListener('input', () => { ord.field = fInp.value; });
					const dirSel = document.createElement('select');
					for (const opt of [{ v: 'Asc', l: 'По возрастанию' }, { v: 'Desc', l: 'По убыванию' }]) {
						const o = document.createElement('option');
						o.value = opt.v;
						o.textContent = opt.l;
						dirSel.append(o);
					}
					dirSel.value = ord.orderType === 'Desc' ? 'Desc' : 'Asc';
					dirSel.addEventListener('change', () => { ord.orderType = dirSel.value; });
					const upBtn = element('button', 'data-tool-btn', '↑');
					upBtn.type = 'button';
					upBtn.disabled = idx === 0;
					upBtn.addEventListener('click', () => {
						if (idx > 0) {
							const tmp = items[idx - 1];
							items[idx - 1] = items[idx];
							items[idx] = tmp;
							renderDlSubTab();
						}
					});
					const delBtn = element('button', 'data-tool-btn', '×');
					delBtn.type = 'button';
					delBtn.addEventListener('click', () => {
						items.splice(idx, 1);
						renderDlSubTab();
					});
					row.append(useChk, fInp, dirSel, upBtn, delBtn);
					dlSubTabContent.append(row);
				});
			} else if (activeDlSubTab === 'group') {
				if (!Array.isArray(workingListSettings.items)) {
					workingListSettings.items = [];
				}
				const bar = element('div', 'ca-filter-toolbar');
				const addBtn = element('button', 'data-tool-btn', '+ Добавить группировку');
				addBtn.type = 'button';
				addBtn.addEventListener('click', () => {
					workingListSettings.items.push({
						kind: 'StructureItemGroup',
						groupItems: [{ kind: 'field', field: (fieldCands[0] && fieldCands[0].name) || 'Parent', groupType: 'Items' }],
						order: { items: [] },
						selection: { items: [{ kind: 'auto' }] },
					});
					renderDlSubTab();
				});
				bar.append(addBtn);
				dlSubTabContent.append(bar);
				const groups = workingListSettings.items.filter((it) => it && it.kind === 'StructureItemGroup');
				if (groups.length === 0) {
					dlSubTabContent.append(element('div', 'empty-note', 'Группировки не заданы'));
				}
				groups.forEach((grp, idx) => {
					const row = element('div', 'dl-sub-row');
					const useChk = document.createElement('input');
					useChk.type = 'checkbox';
					useChk.checked = grp.use !== false;
					useChk.addEventListener('change', () => {
						if (useChk.checked) { delete grp.use; } else { grp.use = false; }
					});
					if (!Array.isArray(grp.groupItems)) { grp.groupItems = []; }
					const gi0 = grp.groupItems[0] || { kind: 'field', field: '', groupType: 'Items' };
					const fInp = element('input');
					fInp.type = 'text';
					fInp.value = gi0.field || '';
					fInp.placeholder = 'Поле группировки...';
					fInp.addEventListener('input', () => {
						if (!Array.isArray(grp.groupItems)) { grp.groupItems = []; }
						if (!grp.groupItems[0]) { grp.groupItems[0] = { kind: 'field', field: '', groupType: 'Items' }; }
						grp.groupItems[0].field = fInp.value;
					});
					const gtSel = document.createElement('select');
					for (const gt of ['Items', 'Hierarchy', 'HierarchyOnly']) {
						const o = document.createElement('option');
						o.value = gt;
						o.textContent = gt;
						gtSel.append(o);
					}
					gtSel.value = gi0.groupType || 'Items';
					gtSel.addEventListener('change', () => {
						if (!Array.isArray(grp.groupItems)) { grp.groupItems = []; }
						if (!grp.groupItems[0]) { grp.groupItems[0] = { kind: 'field', field: fInp.value, groupType: gtSel.value }; }
						grp.groupItems[0].groupType = gtSel.value;
					});
					const delBtn = element('button', 'data-tool-btn', '×');
					delBtn.type = 'button';
					delBtn.addEventListener('click', () => {
						const realIdx = workingListSettings.items.indexOf(grp);
						if (realIdx >= 0) { workingListSettings.items.splice(realIdx, 1); }
						renderDlSubTab();
					});
					row.append(useChk, element('span', null, `#${idx + 1}`), fInp, gtSel, delBtn);
					dlSubTabContent.append(row);
				});
			} else if (activeDlSubTab === 'ca') {
				if (!workingListSettings.conditionalAppearance) {
					workingListSettings.conditionalAppearance = { items: [] };
				}
				const caItems = workingListSettings.conditionalAppearance.items || [];
				const bar = element('div', 'ca-filter-toolbar');
				const addBtn = element('button', 'data-tool-btn', '+ Добавить правило');
				addBtn.type = 'button';
				addBtn.addEventListener('click', () => {
					caItems.push({
						presentation: writeDcsLocalString('Правило ' + (caItems.length + 1)),
						selection: [],
						appearance: [{ parameter: 'ЦветФона', canonicalKey: 'BackColor', value: { kind: 'color', value: '#FFF5CC' } }],
					});
					renderDlSubTab();
				});
				bar.append(addBtn);
				dlSubTabContent.append(bar);
				if (caItems.length === 0) {
					dlSubTabContent.append(element('div', 'empty-note', 'Правила условного оформления списка не заданы'));
				}
				caItems.forEach((rule, idx) => {
					const row = element('div', 'dl-sub-row');
					const useChk = document.createElement('input');
					useChk.type = 'checkbox';
					useChk.checked = rule.use !== false;
					useChk.addEventListener('change', () => {
						if (useChk.checked) { delete rule.use; } else { rule.use = false; }
					});
					const pInp = element('input');
					pInp.type = 'text';
					pInp.value = readDcsLocalText(rule.presentation) || ('Правило ' + (idx + 1));
					pInp.addEventListener('input', () => { rule.presentation = writeDcsLocalString(pInp.value); });
					const delBtn = element('button', 'data-tool-btn', '×');
					delBtn.type = 'button';
					delBtn.addEventListener('click', () => {
						caItems.splice(idx, 1);
						renderDlSubTab();
					});
					row.append(useChk, pInp, delBtn);
					dlSubTabContent.append(row);
				});
			} else if (activeDlSubTab === 'items') {
				if (!workingListSettings.selection) {
					workingListSettings.selection = { items: [] };
				}
				const selItems = workingListSettings.selection.items || [];
				const bar = element('div', 'ca-filter-toolbar');
				const addBtn = element('button', 'data-tool-btn', '+ Добавить поле');
				addBtn.type = 'button';
				addBtn.addEventListener('click', () => {
					selItems.push({ kind: 'field', field: (fieldCands[0] && fieldCands[0].name) || '' });
					renderDlSubTab();
				});
				bar.append(addBtn);
				dlSubTabContent.append(bar);
				if (selItems.length === 0) {
					dlSubTabContent.append(element('div', 'empty-note', 'Выбранные поля не заданы (по умолчанию Авто)'));
				}
				selItems.forEach((it, idx) => {
					const row = element('div', 'dl-sub-row');
					const useChk = document.createElement('input');
					useChk.type = 'checkbox';
					useChk.checked = it.use !== false;
					useChk.addEventListener('change', () => {
						if (useChk.checked) { delete it.use; } else { it.use = false; }
					});
					const inp = element('input');
					inp.type = 'text';
					const normKind = String(it.kind || '').toLowerCase();
					inp.value = it.field || (normKind === 'auto' ? 'Авто' : '');
					inp.placeholder = 'Поле...';
					inp.addEventListener('input', () => {
						const trimmed = inp.value.trim();
						if (trimmed === 'Авто' || trimmed === '') {
							it.kind = 'auto';
							delete it.field;
						} else {
							it.kind = 'field';
							it.field = trimmed;
						}
					});
					const delBtn = element('button', 'data-tool-btn', '×');
					delBtn.type = 'button';
					delBtn.addEventListener('click', () => {
						selItems.splice(idx, 1);
						renderDlSubTab();
					});
					row.append(useChk, inp, delBtn);
					dlSubTabContent.append(row);
				});
			} else if (activeDlSubTab === 'user') {
				const grid = element('div', 'dl-user-grid');
				grid.append(
					element('strong', null, 'Секция'),
					element('strong', null, 'Режим отображения'),
					element('strong', null, 'ID настройки'),
					element('strong', null, 'Представление')
				);
				const addUserRow = (label, getObj, ensureObj, keyPrefix) => {
					grid.append(element('span', null, label));
					const kView = keyPrefix ? keyPrefix + 'ViewMode' : 'viewMode';
					const kId = keyPrefix ? keyPrefix + 'UserSettingID' : 'userSettingID';
					const kPres = keyPrefix ? keyPrefix + 'UserSettingPresentation' : 'userSettingPresentation';
					const obj = getObj() || {};
					const vmSel = document.createElement('select');
					for (const vm of ['Auto', 'Normal', 'Inaccessible', 'QuickAccess']) {
						const o = document.createElement('option');
						o.value = vm;
						o.textContent = vm;
						vmSel.append(o);
					}
					vmSel.value = obj[kView] || 'Auto';
					vmSel.addEventListener('change', () => {
						const target = ensureObj();
						target[kView] = vmSel.value;
					});
					const idInp = element('input');
					idInp.type = 'text';
					idInp.value = obj[kId] || '';
					idInp.addEventListener('input', () => {
						const target = ensureObj();
						target[kId] = idInp.value;
					});
					const presInp = element('input');
					presInp.type = 'text';
					const presObj = obj[kPres];
					presInp.value = (presObj && presObj.text) || (typeof presObj === 'string' ? presObj : '');
					presInp.addEventListener('input', () => {
						const target = ensureObj();
						target[kPres] = presInp.value ? { text: presInp.value } : undefined;
					});
					grid.append(vmSel, idInp, presInp);
				};
				addUserRow('Отбор', () => workingListSettings.filter, () => {
					if (!workingListSettings.filter) { workingListSettings.filter = { items: [] }; }
					return workingListSettings.filter;
				}, '');
				addUserRow('Сортировка', () => workingListSettings.order, () => {
					if (!workingListSettings.order) { workingListSettings.order = { items: [] }; }
					return workingListSettings.order;
				}, '');
				addUserRow('Условное оформление', () => workingListSettings.conditionalAppearance, () => {
					if (!workingListSettings.conditionalAppearance) { workingListSettings.conditionalAppearance = { items: [] }; }
					return workingListSettings.conditionalAppearance;
				}, '');
				addUserRow('Элементы структуры', () => ({
					itemsViewMode: workingListSettings.itemsViewMode,
					itemsUserSettingID: workingListSettings.itemsUserSettingID,
					itemsUserSettingPresentation: workingListSettings.itemsUserSettingPresentation,
				}), () => workingListSettings, 'items');
				// Normalize camelCase keys for items
				dlSubTabContent.append(grid);
			}
		};

		if (dlSubTabs) {
			for (const btn of dlSubTabs.querySelectorAll('.dl-subtab-btn')) {
				btn.addEventListener('click', () => {
					activeDlSubTab = btn.dataset.dlSubtab || 'filter';
					renderDlSubTab();
				});
			}
		}

		const showError = (msg) => {
			if (!errorBox) { return; }
			if (!msg) {
				errorBox.classList.add('hidden');
				errorBox.textContent = '';
			} else {
				errorBox.textContent = msg;
				errorBox.classList.remove('hidden');
			}
		};

		const switchTab = (tabName) => {
			if (tabsWrap) {
				for (const btn of tabsWrap.querySelectorAll('.dl-tab')) {
					btn.classList.toggle('is-active', btn.dataset.dlTab === tabName);
				}
			}
			for (const [k, el] of Object.entries(tabPanels)) {
				if (el) { el.classList.toggle('hidden', k !== tabName); }
			}
		};

		const syncMainTableSelect = () => {
			if (!mainTableSelect) { return; }
			mainTableSelect.textContent = '';
			const addOpt = (val, label) => {
				const o = document.createElement('option');
				o.value = val;
				o.textContent = label;
				mainTableSelect.append(o);
			};
			addOpt('', '');
			const seen = new Set(['']);
			for (const st of sourceTables) {
				const val = st.edtMainTable || st.queryTable || '';
				if (val && !seen.has(val)) {
					seen.add(val);
					addOpt(val, st.label || formatMainTableRu(val) || val);
				}
			}
			if (currentMainTable && !seen.has(currentMainTable)) {
				seen.add(currentMainTable);
				addOpt(currentMainTable, formatMainTableRu(currentMainTable) || currentMainTable);
			}
			mainTableSelect.value = currentMainTable || '';
		};

		const syncControlsState = () => {
			const hasMain = Boolean((currentMainTable || '').trim());
			if (dynamicDataRead) {
				if (!hasMain) {
					dynamicDataRead.checked = false;
					dynamicDataRead.disabled = true;
				} else {
					dynamicDataRead.disabled = false;
				}
			}
			if (keyTypeSelect) {
				if (hasMain) {
					keyTypeSelect.value = 'Auto';
					keyTypeSelect.disabled = true;
				} else {
					keyTypeSelect.disabled = false;
				}
			}
			const kType = keyTypeSelect ? keyTypeSelect.value : 'Auto';
			const enableKeyFields = !hasMain && (kType === 'FieldValue' || kType === 'RowKey');
			if (keyFieldInput) {
				if (!enableKeyFields && hasMain) { keyFieldInput.value = ''; }
				keyFieldInput.disabled = !enableKeyFields;
			}
			if (keyFieldsBtn) { keyFieldsBtn.disabled = !enableKeyFields; }
			if (keyFieldsClearBtn) { keyFieldsClearBtn.disabled = !enableKeyFields; }
			if (generateBtn) { generateBtn.disabled = !hasMain; }
		};

		const renderFieldsTable = () => {
			if (!fieldsBody) { return; }
			fieldsBody.textContent = '';
			dlFields.forEach((f, idx) => {
				const tr = document.createElement('tr');
				if (selFieldIdx === idx) { tr.classList.add('is-selected'); }
				tr.addEventListener('click', () => { selFieldIdx = idx; renderFieldsTable(); });
				const mkTextCell = (prop, placeholder) => {
					const td = document.createElement('td');
					const inp = document.createElement('input');
					inp.type = 'text';
					inp.value = f[prop] || '';
					inp.placeholder = placeholder || '';
					inp.addEventListener('input', () => { f[prop] = inp.value; });
					td.append(inp);
					return td;
				};
				const mkBoolCell = (prop) => {
					const td = document.createElement('td');
					td.className = 'dl-cell-center';
					const chk = document.createElement('input');
					chk.type = 'checkbox';
					chk.checked = f[prop] === false;
					chk.addEventListener('change', () => { f[prop] = chk.checked ? false : undefined; });
					td.append(chk);
					return td;
				};
				tr.append(
					mkTextCell('field', 'Поле'),
					mkTextCell('dataPath', 'Путь'),
					mkTextCell('title', 'Автозаголовок'),
					mkBoolCell('useRestrictionField'),
					mkBoolCell('useRestrictionCondition'),
					mkBoolCell('useRestrictionGroup'),
					mkBoolCell('useRestrictionOrder')
				);
				fieldsBody.append(tr);
			});
		};

		const renderCalcTable = () => {
			if (!calcFieldsBody) { return; }
			calcFieldsBody.textContent = '';
			dlCalcFields.forEach((c, idx) => {
				const tr = document.createElement('tr');
				if (selCalcIdx === idx) { tr.classList.add('is-selected'); }
				tr.addEventListener('click', () => { selCalcIdx = idx; renderCalcTable(); });
				const mkCell = (prop, ph) => {
					const td = document.createElement('td');
					const inp = document.createElement('input');
					inp.type = 'text';
					inp.value = c[prop] || '';
					inp.placeholder = ph || '';
					inp.addEventListener('input', () => { c[prop] = inp.value; });
					td.append(inp);
					return td;
				};
				tr.append(
					mkCell('dataPath', 'ВычисляемоеПоле1'),
					mkCell('expression', 'Выражение'),
					mkCell('title', 'Заголовок')
				);
				calcFieldsBody.append(tr);
			});
		};

		const renderParamsTable = () => {
			if (!paramsBody) { return; }
			paramsBody.textContent = '';
			dlParams.forEach((p, idx) => {
				const tr = document.createElement('tr');
				if (selParamIdx === idx) { tr.classList.add('is-selected'); }
				tr.addEventListener('click', () => { selParamIdx = idx; renderParamsTable(); });
				const mkCell = (prop, ph) => {
					const td = document.createElement('td');
					const inp = document.createElement('input');
					inp.type = 'text';
					inp.value = p[prop] || '';
					inp.placeholder = ph || '';
					inp.addEventListener('input', () => { p[prop] = inp.value; });
					td.append(inp);
					return td;
				};
				const tdUse = document.createElement('td');
				tdUse.className = 'dl-cell-center';
				const chkUse = document.createElement('input');
				chkUse.type = 'checkbox';
				chkUse.checked = Boolean(p.useRestriction);
				chkUse.addEventListener('change', () => { p.useRestriction = chkUse.checked; });
				tdUse.append(chkUse);

				tr.append(
					mkCell('name', 'ИмяПараметра'),
					mkCell('title', 'Заголовок'),
					mkCell('expression', ''),
					tdUse
				);
				paramsBody.append(tr);
			});
		};

		const syncFieldsFromQuery = (qText) => {
			const extracted = extractTopLevelQueryFields(qText);
			if (extracted.length === 0) { return; }
			const byPath = new Map(dlFields.map((f) => [f.dataPath, f]));
			for (const item of extracted) {
				if (!byPath.has(item.dataPath)) {
					dlFields.push({
						field: item.field,
						dataPath: item.dataPath,
						title: '',
					});
				}
			}
			renderFieldsTable();
		};

		const syncParamsFromNames = (names) => {
			const existing = new Set(dlParams.map((p) => p.name));
			for (const n of names || []) {
				if (n && !existing.has(n)) {
					existing.add(n);
					dlParams.push({
						name: n,
						title: '',
						expression: '',
						useRestriction: false,
					});
				}
			}
			renderParamsTable();
		};

		const close = () => {
			hideModal(modal);
			showError('');
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (tabsWrap) {
			tabsWrap.addEventListener('click', (ev) => {
				const btn = ev.target && ev.target.closest ? ev.target.closest('.dl-tab') : null;
				if (btn && btn.dataset.dlTab) { switchTab(btn.dataset.dlTab); }
			});
		}
		if (mainTableSelect) {
			mainTableSelect.addEventListener('change', () => {
				currentMainTable = mainTableSelect.value || '';
				syncControlsState();
			});
		}
		if (mainTableBtn) {
			mainTableBtn.addEventListener('click', () => {
				mainTableModal.open({
					attrName: activeAttrName,
					currentMainTable,
					onPicked: (val) => {
						currentMainTable = val || '';
						syncMainTableSelect();
						syncControlsState();
					},
				});
			});
		}
		if (mainTableClearBtn) {
			mainTableClearBtn.addEventListener('click', () => {
				currentMainTable = '';
				syncMainTableSelect();
				syncControlsState();
			});
		}
		if (keyTypeSelect) { keyTypeSelect.addEventListener('change', syncControlsState); }
		if (keyFieldsBtn) {
			keyFieldsBtn.addEventListener('click', () => {
				const qFields = extractTopLevelQueryFields(queryTextarea ? queryTextarea.value : '').map((f) => f.dataPath);
				const fromRows = dlFields.map((f) => f.dataPath || f.field).filter(Boolean);
				const candidates = [...new Set([...fromRows, ...qFields])];
				const current = keyFieldInput
					? keyFieldInput.value.split(',').map((s) => s.trim()).filter(Boolean)
					: [];
				keyFieldsModal.open({
					candidates,
					selected: current,
					onPicked: (picked) => {
						if (keyFieldInput) { keyFieldInput.value = picked.join(', '); }
					},
				});
			});
		}
		if (keyFieldsClearBtn) {
			keyFieldsClearBtn.addEventListener('click', () => {
				if (keyFieldInput) { keyFieldInput.value = ''; }
			});
		}
		if (fieldAddBtn) {
			fieldAddBtn.addEventListener('click', () => {
				dlFields.push({
					field: '',
					dataPath: '',
					title: '',
				});
				selFieldIdx = dlFields.length - 1;
				renderFieldsTable();
			});
		}
		if (fieldRefreshBtn) {
			fieldRefreshBtn.addEventListener('click', () => {
				syncFieldsFromQuery(queryTextarea ? queryTextarea.value : '');
			});
		}
		if (fieldDelBtn) {
			fieldDelBtn.addEventListener('click', () => {
				if (selFieldIdx >= 0 && selFieldIdx < dlFields.length) {
					dlFields.splice(selFieldIdx, 1);
					selFieldIdx = Math.min(selFieldIdx, dlFields.length - 1);
					renderFieldsTable();
				}
			});
		}
		if (calcAddBtn) {
			calcAddBtn.addEventListener('click', () => {
				dlCalcFields.push({ dataPath: 'Поле' + (dlCalcFields.length + 1), expression: '', title: '' });
				selCalcIdx = dlCalcFields.length - 1;
				renderCalcTable();
			});
		}
		if (calcDelBtn) {
			calcDelBtn.addEventListener('click', () => {
				if (selCalcIdx >= 0 && selCalcIdx < dlCalcFields.length) {
					dlCalcFields.splice(selCalcIdx, 1);
					selCalcIdx = Math.min(selCalcIdx, dlCalcFields.length - 1);
					renderCalcTable();
				}
			});
		}
		if (paramAddBtn) {
			paramAddBtn.addEventListener('click', () => {
				dlParams.push({ name: 'Параметр' + (dlParams.length + 1), title: '', expression: '', useRestriction: false });
				selParamIdx = dlParams.length - 1;
				renderParamsTable();
			});
		}
		if (paramExtractBtn) {
			paramExtractBtn.addEventListener('click', () => {
				syncParamsFromNames(extractParamsFromQueryText(queryTextarea ? queryTextarea.value : ''));
			});
		}
		if (paramDelBtn) {
			paramDelBtn.addEventListener('click', () => {
				if (selParamIdx >= 0 && selParamIdx < dlParams.length) {
					dlParams.splice(selParamIdx, 1);
					selParamIdx = Math.min(selParamIdx, dlParams.length - 1);
					renderParamsTable();
				}
			});
		}
		if (generateBtn) {
			generateBtn.addEventListener('click', () => {
				vscode.postMessage({ type: 'generateDynamicListQuery', mainTable: currentMainTable });
			});
		}
		if (openQbBtn) {
			openQbBtn.addEventListener('click', () => {
				vscode.postMessage({
					type: 'openQueryBuilderForDynamicList',
					attrName: activeAttrName,
					queryText: queryTextarea ? queryTextarea.value : '',
				});
			});
		}
		if (queryTextarea) {
			queryTextarea.addEventListener('input', () => {
				if (customQueryCheck && queryTextarea.value.trim()) {
					customQueryCheck.checked = true;
				}
			});
		}
		if (okBtn) {
			okBtn.addEventListener('click', () => {
				if (!activeAttrName) { return; }
				showError('');
				const qText = queryTextarea ? queryTextarea.value : '';
				const kType = keyTypeSelect ? keyTypeSelect.value : 'Auto';
				const kFields = !currentMainTable && (kType === 'FieldValue' || kType === 'RowKey') && keyFieldInput
					? keyFieldInput.value.split(',').map((s) => s.trim()).filter(Boolean)
					: [];
				const isCustom = (customQueryCheck && customQueryCheck.checked) || Boolean(qText.trim());
				vscode.postMessage({
					type: 'applyDynamicListSettings',
					attrName: activeAttrName,
					dynamicList: {
						mainTable: currentMainTable,
						customQuery: isCustom,
						dynamicDataRead: currentMainTable ? (dynamicDataRead ? dynamicDataRead.checked : true) : false,
						autoFillAvailableFields: autoFill ? autoFill.checked : true,
						getInvisibleFieldPresentations: getInvisibleCheck ? getInvisibleCheck.checked : true,
						autoSaveUserSettings: autoSaveCheck ? autoSaveCheck.checked : true,
						queryText: qText,
						keyType: currentMainTable ? 'Auto' : kType,
						keyField: kFields,
						fields: dlFields.filter((f) => (f.dataPath || f.field || '').trim()),
						calculatedFields: dlCalcFields.filter((c) => (c.dataPath || '').trim()),
						parameters: dlParams.filter((p) => (p.name || '').trim()),
					},
					listSettings: workingListSettings,
				});
			});
		}
		if (modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}

		return {
			open: (payload) => {
				activeAttrName = (payload && payload.attrName) || '';
				const dl = (payload && payload.dynamicList) || {};
				currentMainTable = dl.mainTable || '';
				sourceTables = Array.isArray(payload && payload.sourceTables) ? payload.sourceTables : [];
				dlFields = Array.isArray(dl.fields) ? dl.fields.map((f) => Object.assign({}, f)) : [];
				dlCalcFields = Array.isArray(dl.calculatedFields) ? dl.calculatedFields.map((c) => Object.assign({}, c)) : [];
				dlParams = Array.isArray(dl.parameters) ? dl.parameters.map((p) => Object.assign({}, p)) : [];
				dlAvailFields = Array.isArray(payload && payload.availableFields) ? payload.availableFields : [];
				workingListSettings = (payload && payload.listSettings)
					? JSON.parse(JSON.stringify(payload.listSettings))
					: { selection: { items: [] }, items: [] };
				if (workingListSettings.itemsviewMode && !workingListSettings.itemsViewMode) {
					workingListSettings.itemsViewMode = workingListSettings.itemsviewMode;
				}
				activeDlSubTab = 'filter';
				selFieldIdx = dlFields.length > 0 ? 0 : -1;
				selCalcIdx = dlCalcFields.length > 0 ? 0 : -1;
				selParamIdx = dlParams.length > 0 ? 0 : -1;

				if (titleEl) {
					titleEl.textContent = activeAttrName ? `Динамический список: ${activeAttrName}` : 'Динамический список';
				}
				if (dynamicDataRead) { dynamicDataRead.checked = Boolean(dl.dynamicDataRead); }
				if (autoFill) { autoFill.checked = dl.autoFillAvailableFields !== false; }
				if (customQueryCheck) { customQueryCheck.checked = Boolean(dl.customQuery); }
				if (getInvisibleCheck) { getInvisibleCheck.checked = dl.getInvisibleFieldPresentations !== false; }
				if (autoSaveCheck) { autoSaveCheck.checked = dl.autoSaveUserSettings !== false; }
				if (keyTypeSelect) { keyTypeSelect.value = dl.keyType || 'Auto'; }
				if (keyFieldInput) { keyFieldInput.value = Array.isArray(dl.keyField) ? dl.keyField.join(', ') : ''; }
				if (queryTextarea) { queryTextarea.value = dl.queryText || ''; }
				if (settingsSummary) {
					const st = dl.listSettingsSummary || {};
					settingsSummary.textContent = `Внутриигровые настройки СКД (<listSettings>): отборов — ${st.filterCount || 0}, полей сортировки — ${st.orderCount || 0}, группировок — ${st.groupCount || 0}, условное оформление — ${st.appearanceCount || 0}.`;
				}
				showError('');
				switchTab('query');
				syncMainTableSelect();
				syncControlsState();
				renderFieldsTable();
				renderCalcTable();
				renderParamsTable();
				renderDlSubTab();
				showModal(modal);
			},
			openQueryBuilderModal: (payload) => {
				const q = (payload && typeof payload.queryText === 'string')
					? payload.queryText
					: (queryTextarea ? queryTextarea.value : '');
				const attrNameForTab = (payload && payload.attrName) || activeAttrName;
				queryBuilderModal.open({
					queryText: q,
					isDcsMode: false,
					showOpenInTab: true,
					qlFunctions: (payload && Array.isArray(payload.qlFunctions))
						? payload.qlFunctions
						: (Array.isArray(data.qlFunctions) ? data.qlFunctions : []),
					onOpenInTab: (tabPayload) => {
						vscode.postMessage({
							type: 'openQueryBuilderInTab',
							attrName: attrNameForTab,
							queryText: (tabPayload && tabPayload.queryText) || q,
							payload: Object.assign({ attrName: attrNameForTab, isDcsMode: false }, tabPayload || {}),
						});
					},
					onApply: (resData) => {
						const qText = (resData && resData.queryText) || '';
						if (queryTextarea) { queryTextarea.value = qText; }
						if (Array.isArray(resData && resData.sourceTables)) {
							sourceTables = resData.sourceTables;
							syncMainTableSelect();
						}
						if (customQueryCheck && qText.trim()) {
							customQueryCheck.checked = true;
						}
						syncFieldsFromQuery(qText);
						syncParamsFromNames((resData && resData.extractedParams) || extractParamsFromQueryText(qText));
						syncControlsState();
					},
				});
			},
			setQueryText: (text, nextSourceTables, nextExtractedParams) => {
				const qText = text || '';
				if (queryTextarea) { queryTextarea.value = qText; }
				if (customQueryCheck && qText.trim()) { customQueryCheck.checked = true; }
				if (Array.isArray(nextSourceTables)) {
					sourceTables = nextSourceTables;
					syncMainTableSelect();
				}
				syncFieldsFromQuery(qText);
				if (Array.isArray(nextExtractedParams)) {
					syncParamsFromNames(nextExtractedParams);
				}
				syncControlsState();
			},
			handleSaveResult: (res) => {
				if (res && res.ok) {
					close();
					return;
				}
				const errs = Array.isArray(res && res.errors) ? res.errors : [];
				showError(errs.join(' ') || 'Некорректные настройки динамического списка');
			},
		};
	}

	function setUpRolesAccessModal() {
		const modal = document.getElementById('rolesAccessModal');
		const titleEl = document.getElementById('raModalTitle');
		const closeBtn = document.getElementById('raCloseBtn');
		const cancelBtn = document.getElementById('raCancelBtn');
		const okBtn = document.getElementById('raOkBtn');
		const commonCheck = document.getElementById('raCommonCheck');
		const resetBtn = document.getElementById('raResetBtn');
		const searchInput = document.getElementById('raSearch');
		const searchClear = document.getElementById('raSearchClear');
		const listHost = document.getElementById('raList');

		let activePayload = null;
		let rolesList = [];
		const roleStateMap = new Map(); // Role.Name -> true | false (отсутствие = По умолчанию)

		const close = () => {
			hideModal(modal);
		};

		const render = () => {
			if (!listHost) { return; }
			listHost.textContent = '';
			const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
			const filtered = rolesList.filter((r) =>
				!q || r.name.toLowerCase().includes(q) || (r.synonym || '').toLowerCase().includes(q)
			);
			if (filtered.length === 0) {
				listHost.append(element('div', 'empty-note', 'Роли не найдены'));
				return;
			}
			for (const role of filtered) {
				const row = element('div', 'te-row ra-row');
				const labelText = role.synonym && role.synonym !== role.name ? `${role.name} (${role.synonym})` : role.name;
				row.append(element('span', 'te-label', labelText));

				const cur = roleStateMap.has(role.fullName) ? roleStateMap.get(role.fullName) : null;
				const grp = element('span', 'ra-state-group');
				const mkBtn = (text, stateVal, extraCls) => {
					const b = element('button', 'ra-state-btn' + (extraCls ? ' ' + extraCls : '') + (cur === stateVal ? ' is-active' : ''), text);
					b.type = 'button';
					b.addEventListener('click', (ev) => {
						ev.stopPropagation();
						if (stateVal === null) {
							roleStateMap.delete(role.fullName);
						} else {
							roleStateMap.set(role.fullName, stateVal);
						}
						render();
					});
					return b;
				};
				grp.append(mkBtn('По умолч.', null, ''));
				grp.append(mkBtn('Да', true, 'is-allow'));
				grp.append(mkBtn('Нет', false, 'is-deny'));
				row.append(grp);
				listHost.append(row);
			}
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (resetBtn) {
			resetBtn.addEventListener('click', () => {
				roleStateMap.clear();
				render();
			});
		}
		if (searchInput) { searchInput.addEventListener('input', render); }
		if (searchClear && searchInput) {
			searchClear.addEventListener('click', () => { searchInput.value = ''; render(); });
		}
		if (okBtn) {
			okBtn.addEventListener('click', () => {
				if (!activePayload) { return; }
				const forRoles = [];
				for (const [role, value] of roleStateMap.entries()) {
					forRoles.push({ role, value });
				}
				vscode.postMessage({
					type: 'applyRolesAccess',
					attrName: activePayload.attrName,
					colName: activePayload.colName,
					accessField: activePayload.accessField,
					accessValue: {
						common: commonCheck ? commonCheck.checked : true,
						forRoles,
					},
				});
				close();
			});
		}
		if (modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}

		return {
			open: (payload) => {
				activePayload = payload;
				const val = (payload && payload.value) || { common: true, forRoles: [] };
				if (titleEl) {
					titleEl.textContent = (payload.accessField === 'edit' ? 'Редактирование' : 'Просмотр') + ': права ролей';
				}
				if (commonCheck) { commonCheck.checked = val.common !== false; }
				roleStateMap.clear();
				const seen = new Set();
				rolesList = [];
				for (const r of (payload && payload.roles) || []) {
					seen.add(r.fullName);
					rolesList.push(r);
				}
				for (const fr of val.forRoles || []) {
					if (fr.role) {
						roleStateMap.set(fr.role, Boolean(fr.value));
						if (!seen.has(fr.role)) {
							seen.add(fr.role);
							const short = fr.role.replace(/^Role\./, '');
							rolesList.push({ name: short, synonym: short, fullName: fr.role });
						}
					}
				}
				if (searchInput) { searchInput.value = ''; }
				render();
				showModal(modal);
			},
		};
	}

	function setUpFunctionalOptionsModal() {
		const modal = document.getElementById('functionalOptionsModal');
		const closeBtn = document.getElementById('foCloseBtn');
		const cancelBtn = document.getElementById('foCancelBtn');
		const clearBtn = document.getElementById('foClearBtn');
		const okBtn = document.getElementById('foOkBtn');
		const searchInput = document.getElementById('foSearch');
		const searchClear = document.getElementById('foSearchClear');
		const listHost = document.getElementById('foList');

		let activePayload = null;
		let allOptions = [];
		const selectedSet = new Set();

		const close = () => {
			hideModal(modal);
		};

		const render = () => {
			if (!listHost) { return; }
			listHost.textContent = '';
			const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
			const filtered = allOptions.filter((o) =>
				!q || o.name.toLowerCase().includes(q) || (o.synonym || '').toLowerCase().includes(q)
			);
			if (filtered.length === 0) {
				listHost.append(element('div', 'empty-note', 'Функциональные опции не найдены'));
				return;
			}
			for (const opt of filtered) {
				const row = element('div', 'te-row');
				const chk = document.createElement('input');
				chk.type = 'checkbox';
				chk.checked = selectedSet.has(opt.fullName);
				chk.addEventListener('change', () => {
					if (chk.checked) { selectedSet.add(opt.fullName); } else { selectedSet.delete(opt.fullName); }
				});
				row.append(chk);
				const labelText = opt.synonym && opt.synonym !== opt.name ? `${opt.name} (${opt.synonym})` : opt.name;
				row.append(element('span', 'te-label', labelText));
				row.addEventListener('click', (ev) => {
					if (ev.target !== chk) {
						chk.checked = !chk.checked;
						if (chk.checked) { selectedSet.add(opt.fullName); } else { selectedSet.delete(opt.fullName); }
					}
				});
				listHost.append(row);
			}
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (clearBtn) {
			clearBtn.addEventListener('click', () => {
				selectedSet.clear();
				render();
			});
		}
		if (searchInput) { searchInput.addEventListener('input', render); }
		if (searchClear && searchInput) {
			searchClear.addEventListener('click', () => { searchInput.value = ''; render(); });
		}
		if (okBtn) {
			okBtn.addEventListener('click', () => {
				if (!activePayload) { return; }
				vscode.postMessage({
					type: 'applyFunctionalOptions',
					attrName: activePayload.attrName,
					colName: activePayload.colName,
					commandName: activePayload.commandName,
					itemName: activePayload.itemName,
					functionalOptions: [...selectedSet],
				});
				close();
			});
		}
		if (modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}

		return {
			open: (payload) => {
				activePayload = payload;
				selectedSet.clear();
				const seen = new Set();
				allOptions = [];
				for (const o of (payload && payload.options) || []) {
					seen.add(o.fullName);
					allOptions.push(o);
				}
				for (const sel of (payload && payload.selected) || []) {
					if (sel) {
						selectedSet.add(sel);
						if (!seen.has(sel)) {
							seen.add(sel);
							const short = sel.replace(/^FunctionalOption\./, '');
							allOptions.push({ name: short, synonym: short, fullName: sel });
						}
					}
				}
				if (searchInput) { searchInput.value = ''; }
				render();
				showModal(modal);
			},
		};
	}

	function setUpCommandPickerModal() {
		const modal = document.getElementById('commandPickerModal');
		const titleEl = document.getElementById('cpModalTitle');
		const closeBtn = document.getElementById('cpCloseBtn');
		const searchInput = document.getElementById('cpSearch');
		const searchClear = document.getElementById('cpSearchClear');
		const listHost = document.getElementById('cpList');
		const clearBtn = document.getElementById('cpClearBtn');
		const okBtn = document.getElementById('cpOkBtn');
		const cancelBtn = document.getElementById('cpCancelBtn');

		let activePayload = null;
		let selectedValue = '';

		const close = () => { hideModal(modal); };

		const applyChoice = (val) => {
			if (!activePayload) { close(); return; }
			const value = val || '';
			handlePaletteMessage({ type: 'setDraftValue', key: activePayload.key, value });
			close();
		};

		const normalizeItem = (entry) => {
			if (typeof entry === 'string') {
				return { value: entry, label: entry, hint: '' };
			}
			const val = entry.commandRef || entry.id || entry.value || entry.fullName || entry.name || '';
			const lbl = entry.label || entry.title || entry.name || val;
			const hint = entry.action || entry.hint || (lbl !== val ? val : '');
			return { value: val, label: lbl, hint };
		};

		const render = () => {
			if (!listHost || !activePayload) { return; }
			const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
			listHost.textContent = '';

			const sections = [
				{ title: 'Команды формы', items: (activePayload.formCommands || []).map(normalizeItem) },
				{ title: 'Стандартные команды', items: (activePayload.standardCommands || []).map(normalizeItem) },
				{ title: 'Глобальные команды', items: (activePayload.globalCommands || []).map(normalizeItem) },
			];

			let totalShown = 0;
			for (const sec of sections) {
				const filtered = sec.items.filter((it) =>
					!q || (it.label + ' ' + it.value + ' ' + it.hint).toLowerCase().includes(q)
				);
				if (filtered.length === 0) { continue; }
				totalShown += filtered.length;
				const groupEl = element('div', 'te-group');
				groupEl.append(element('div', 'te-group-head', sec.title + ' (' + filtered.length + ')'));
				for (const item of filtered) {
					const row = element('div', 'te-item' + (selectedValue === item.value ? ' is-selected' : ''));
					row.append(element('span', 'te-label', item.label));
					if (item.hint) {
						row.append(element('span', 'te-hint', item.hint));
					}
					row.addEventListener('click', () => {
						selectedValue = item.value;
						render();
					});
					row.addEventListener('dblclick', () => {
						selectedValue = item.value;
						applyChoice(item.value);
					});
					groupEl.append(row);
				}
				listHost.append(groupEl);
			}
			if (totalShown === 0) {
				listHost.append(element('div', 'empty-note', 'Подходящих команд не найдено'));
			}
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (clearBtn) { clearBtn.addEventListener('click', () => applyChoice('')); }
		if (okBtn) { okBtn.addEventListener('click', () => applyChoice(selectedValue)); }
		if (searchInput) { searchInput.addEventListener('input', render); }
		if (searchClear && searchInput) {
			searchClear.addEventListener('click', () => { searchInput.value = ''; render(); searchInput.focus(); });
		}
		if (modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}

		return {
			open: (payload) => {
				activePayload = payload || {};
				selectedValue = activePayload.currentValue || '';
				if (titleEl) {
					titleEl.textContent = activePayload.key ? `Выбор команды (${activePayload.key})` : 'Выбор команды';
				}
				if (searchInput) { searchInput.value = ''; }
				render();
				showModal(modal);
				if (searchInput) { setTimeout(() => searchInput.focus(), 10); }
			},
		};
	}

	function setUpPicturePickerModal() {
		const modal = document.getElementById('picturePickerModal');
		const titleEl = document.getElementById('ppPicModalTitle');
		const closeBtn = document.getElementById('ppPicCloseBtn');
		const searchInput = document.getElementById('ppPicSearch');
		const searchClear = document.getElementById('ppPicSearchClear');
		const listHost = document.getElementById('ppPicList');
		const clearBtn = document.getElementById('ppPicClearBtn');
		const okBtn = document.getElementById('ppPicOkBtn');
		const cancelBtn = document.getElementById('ppPicCancelBtn');

		let activePayload = null;
		let selectedValue = '';

		const close = () => { hideModal(modal); };

		const applyChoice = (val) => {
			if (!activePayload) { close(); return; }
			const value = val || '';
			handlePaletteMessage({ type: 'setDraftValue', key: activePayload.key, value });
			close();
		};

		const render = () => {
			if (!listHost || !activePayload) { return; }
			const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
			listHost.textContent = '';

			const stdItems = (activePayload.stdPictures || []).map((entry) => {
				const raw = typeof entry === 'string' ? entry : (entry.value || entry.name || '');
				const val = raw.startsWith('StdPicture.') ? raw : 'StdPicture.' + raw;
				const short = val.replace(/^StdPicture\./, '');
				return { value: val, label: short, hint: val, icon: '🖼' };
			});
			const commonItems = (activePayload.commonPictures || []).map((p) => {
				const name = typeof p === 'string' ? p : (p.name || '');
				const val = typeof p === 'string'
					? (p.startsWith('CommonPicture.') ? p : 'CommonPicture.' + p)
					: (p.fullName || ('CommonPicture.' + name));
				const lbl = typeof p !== 'string' && p.synonym && p.synonym !== name
					? `${name} (${p.synonym})`
					: name;
				return { value: val, label: lbl, hint: val, icon: '🧩' };
			});

			const sections = [
				{ title: 'Стандартные картинки (StdPicture)', items: stdItems },
				{ title: 'Общие картинки (CommonPicture)', items: commonItems },
			];

			let totalShown = 0;
			for (const sec of sections) {
				const filtered = sec.items.filter((it) =>
					!q || (it.label + ' ' + it.value).toLowerCase().includes(q)
				);
				if (filtered.length === 0) { continue; }
				totalShown += filtered.length;
				const groupEl = element('div', 'te-group');
				groupEl.append(element('div', 'te-group-head', sec.title + ' (' + filtered.length + ')'));
				for (const item of filtered) {
					const row = element('div', 'te-item' + (selectedValue === item.value ? ' is-selected' : ''));
					row.append(element('span', null, item.icon));
					row.append(element('span', 'te-label', item.label));
					row.append(element('span', 'te-hint', item.hint));
					row.addEventListener('click', () => {
						selectedValue = item.value;
						render();
					});
					row.addEventListener('dblclick', () => {
						selectedValue = item.value;
						applyChoice(item.value);
					});
					groupEl.append(row);
				}
				listHost.append(groupEl);
			}
			if (totalShown === 0) {
				listHost.append(element('div', 'empty-note', 'Подходящих картинок не найдено'));
			}
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (clearBtn) { clearBtn.addEventListener('click', () => applyChoice('')); }
		if (okBtn) { okBtn.addEventListener('click', () => applyChoice(selectedValue)); }
		if (searchInput) { searchInput.addEventListener('input', render); }
		if (searchClear && searchInput) {
			searchClear.addEventListener('click', () => { searchInput.value = ''; render(); searchInput.focus(); });
		}
		if (modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}

		return {
			open: (payload) => {
				activePayload = payload || {};
				selectedValue = activePayload.currentValue || '';
				if (titleEl) {
					titleEl.textContent = activePayload.key ? `Выбор картинки (${activePayload.key})` : 'Выбор картинки';
				}
				if (searchInput) { searchInput.value = ''; }
				render();
				showModal(modal);
				if (searchInput) { setTimeout(() => searchInput.focus(), 10); }
			},
		};
	}

	function setUpCreateHandlerModal() {
		const modal = document.getElementById('createHandlerModal');
		const titleEl = document.getElementById('chModalTitle');
		const closeBtn = document.getElementById('chCloseBtn');
		const subtitleEl = document.getElementById('chSubtitle');
		const modeClient = document.getElementById('chModeClient');
		const modeClientServerNoCtx = document.getElementById('chModeClientServerNoCtx');
		const modeClientServer = document.getElementById('chModeClientServer');
		const cfeBox = document.getElementById('chCfeBox');
		const cfeCallType = document.getElementById('chCfeCallType');
		const openBeside = document.getElementById('chOpenBeside');
		const okBtn = document.getElementById('chOkBtn');
		const cancelBtn = document.getElementById('chCancelBtn');

		let activePayload = null;

		const close = () => {
			activePayload = null;
			hideModal(modal);
		};

		const selectedExecutionMode = () => {
			if (modeClient && modeClient.checked && !modeClient.disabled) { return modeClient.value; }
			if (modeClientServerNoCtx && modeClientServerNoCtx.checked) { return modeClientServerNoCtx.value; }
			if (modeClientServer && modeClientServer.checked) { return modeClientServer.value; }
			return 'atClient';
		};

		const confirm = () => {
			if (!activePayload) { return; }
			const payload = activePayload;
			const executionMode = selectedExecutionMode();
			const callType = payload.isCfe && cfeCallType && cfeCallType.value ? cfeCallType.value : undefined;
			const openBesideFlag = openBeside ? Boolean(openBeside.checked) : true;
			close();
			const msg = {
				type: 'confirmCreateHandler',
				requestId: payload.requestId,
				handlerName: payload.handlerName,
				eventName: payload.eventName,
				executionMode: executionMode,
				openBeside: openBesideFlag,
				itemName: payload.itemName,
				itemType: payload.itemType,
				tableName: payload.tableName,
				isCommand: payload.isCommand,
			};
			if (callType) {
				msg.cfeCallType = callType;
			}
			vscode.postMessage(msg);
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (okBtn) { okBtn.addEventListener('click', confirm); }
		if (modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}
		document.addEventListener('keydown', (ev) => {
			if (!modal || modal.classList.contains('hidden') || !activePayload) { return; }
			if (openModalStack.length > 0 && openModalStack[openModalStack.length - 1] !== modal) {
				return;
			}
			if (ev.key === '1' && modeClient && !modeClient.disabled) {
				ev.preventDefault();
				modeClient.checked = true;
			} else if (ev.key === '2' && modeClientServerNoCtx && !modeClientServerNoCtx.disabled) {
				ev.preventDefault();
				modeClientServerNoCtx.checked = true;
			} else if (ev.key === '3' && modeClientServer && !modeClientServer.disabled) {
				ev.preventDefault();
				modeClientServer.checked = true;
			} else if (ev.key === 'Enter' && ev.target && ev.target.tagName !== 'SELECT' && ev.target.tagName !== 'BUTTON') {
				ev.preventDefault();
				confirm();
			} else if (ev.key === 'Escape') {
				ev.preventDefault();
				close();
			}
		});

		return {
			open: (payload) => {
				activePayload = payload || {};
				if (titleEl) {
					titleEl.textContent = activePayload.handlerName
						? `Создание обработчика: ${activePayload.handlerName}`
						: 'Создание обработчика';
				}
				if (subtitleEl) {
					subtitleEl.textContent = activePayload.label
						|| (activePayload.eventName ? `Событие: ${activePayload.eventName}` : 'Выберите режим выполнения обработчика');
				}
				const serverOnly = Boolean(activePayload.serverOnly);
				if (modeClient) {
					modeClient.disabled = serverOnly;
					modeClient.checked = !serverOnly;
				}
				if (modeClientServerNoCtx) {
					modeClientServerNoCtx.checked = serverOnly;
				}
				if (modeClientServer) {
					modeClientServer.checked = false;
				}
				if (cfeBox) {
					cfeBox.classList.toggle('hidden', !activePayload.isCfe);
				}
				if (cfeCallType) {
					cfeCallType.value = '';
				}
				if (openBeside) {
					openBeside.checked = activePayload.defaultOpenBeside !== false;
				}
				showModal(modal);
				if (okBtn) { setTimeout(() => okBtn.focus(), 10); }
			},
		};
	}

	// =========================================================================
	// 3B: Панель «Командный интерфейс»
	// =========================================================================
	function renderCommandInterface() {
		const treeHost = document.getElementById('cmiTree');
		const availHost = document.getElementById('cmiAvailList');
		const availSearch = document.getElementById('cmiAvailSearch');
		const availSearchClear = document.getElementById('cmiAvailSearchClear');
		const moveUpBtn = document.getElementById('cmiMoveUpBtn');
		const moveDownBtn = document.getElementById('cmiMoveDownBtn');
		const removeBtn = document.getElementById('cmiRemoveBtn');
		if (!treeHost || !availHost) {
			return;
		}
		const ci = content.commandInterface;
		const postMutation = (mutation) => {
			if (!canEditAttributes) { return; }
			vscode.postMessage({ type: 'mutateCommandInterface', mutation });
		};
		const findSelectedMeta = () => {
			if (!ci || !state.selectedCmi) { return null; }
			const all = [...(ci.navigationPanel || []), ...(ci.commandBar || [])];
			return all.find((it) => it.id === state.selectedCmi) || null;
		};
		const syncButtons = () => {
			const sel = findSelectedMeta();
			if (moveUpBtn) { moveUpBtn.disabled = !canEditAttributes || !sel; }
			if (moveDownBtn) { moveDownBtn.disabled = !canEditAttributes || !sel; }
			if (removeBtn) { removeBtn.disabled = !canEditAttributes || !sel; }
		};
		if (!treeHost.dataset.cmiBound) {
			treeHost.dataset.cmiBound = '1';
			if (moveUpBtn) {
				moveUpBtn.addEventListener('click', () => {
					const sel = findSelectedMeta();
					if (sel) { postMutation({ op: 'move', section: sel.section, target: sel.id, direction: 'up' }); }
				});
			}
			if (moveDownBtn) {
				moveDownBtn.addEventListener('click', () => {
					const sel = findSelectedMeta();
					if (sel) { postMutation({ op: 'move', section: sel.section, target: sel.id, direction: 'down' }); }
				});
			}
			if (removeBtn) {
				removeBtn.addEventListener('click', () => {
					const sel = findSelectedMeta();
					if (sel) {
						state.selectedCmi = null;
						postMutation({ op: 'remove', section: sel.section, target: sel.id });
					}
				});
			}
			if (availSearch) {
				availSearch.addEventListener('input', () => renderCommandInterface());
			}
			if (availSearchClear && availSearch) {
				availSearchClear.addEventListener('click', () => {
					availSearch.value = '';
					renderCommandInterface();
				});
			}
		}

		treeHost.textContent = '';
		availHost.textContent = '';
		if (!ci) {
			treeHost.append(element('div', 'empty-note', 'Командный интерфейс недоступен'));
			syncButtons();
			return;
		}

		let draggingAvailCmd = null;
		const renderSection = (title, sectionName, groups) => {
			treeHost.append(element('div', 'cmi-section-title', title));
			for (const grp of groups || []) {
				const grpBox = element('div', 'cmi-group');
				grpBox.append(element('div', 'cmi-group-head', grp.title || grp.id));
				if (canEditAttributes) {
					grpBox.addEventListener('dragover', (ev) => {
						if (!draggingAvailCmd) { return; }
						ev.preventDefault();
						grpBox.classList.add('is-drop-over');
					});
					grpBox.addEventListener('dragleave', () => {
						grpBox.classList.remove('is-drop-over');
					});
					grpBox.addEventListener('drop', (ev) => {
						ev.preventDefault();
						grpBox.classList.remove('is-drop-over');
						if (!draggingAvailCmd) { return; }
						const cmd = draggingAvailCmd;
						draggingAvailCmd = null;
						postMutation({
							op: 'add',
							section: sectionName,
							command: cmd.command,
							group: grp.id,
							commandParameter: cmd.recommendedParameter,
						});
					});
				}
				if (!grp.items || grp.items.length === 0) {
					grpBox.append(element('div', 'empty-note', '(пусто)'));
				}
				for (const item of grp.items || []) {
					const isHiddenCmd = item.userVisibleCommon === false;
					const row = element(
						'div',
						'cmi-row' +
							(state.selectedCmi === item.id ? ' is-selected' : '') +
							(isHiddenCmd ? ' is-hidden-cmd' : '')
					);
					const visChk = document.createElement('input');
					visChk.type = 'checkbox';
					visChk.checked = item.userVisibleCommon !== false;
					visChk.disabled = !canEditAttributes;
					visChk.title = 'Видимость (userVisible.common)';
					visChk.addEventListener('click', (ev) => ev.stopPropagation());
					visChk.addEventListener('change', () => {
						postMutation({
							op: 'setVisibility',
							section: sectionName,
							target: item.id,
							visible: visChk.checked,
						});
					});
					row.append(visChk);
					row.append(element('span', 'cmi-row-label', item.presentation || item.command));
					const controls = element('span', 'cmi-row-controls');
					const grpSel = document.createElement('select');
					grpSel.className = 'cmi-group-select';
					grpSel.disabled = !canEditAttributes;
					grpSel.title = 'Группа командного интерфейса';
					grpSel.addEventListener('click', (ev) => ev.stopPropagation());
					const seenGrps = new Set();
					for (const gOpt of [...(groups || []), ...(item.group ? [{ id: item.group, title: item.groupTitle || item.group }] : [])]) {
						if (!gOpt.id || seenGrps.has(gOpt.id)) { continue; }
						seenGrps.add(gOpt.id);
						const o = document.createElement('option');
						o.value = gOpt.id;
						o.textContent = gOpt.title || gOpt.id;
						grpSel.append(o);
					}
					grpSel.value = item.group || grp.id;
					grpSel.addEventListener('change', () => {
						postMutation({
							op: 'setGroup',
							section: sectionName,
							target: item.id,
							group: grpSel.value,
						});
					});
					const autoVisLbl = element('label', 'cmi-flag-lbl');
					autoVisLbl.title = 'Автовидимость';
					autoVisLbl.addEventListener('click', (ev) => ev.stopPropagation());
					const autoVisChk = document.createElement('input');
					autoVisChk.type = 'checkbox';
					autoVisChk.checked = Boolean(item.autoVisibility);
					autoVisChk.disabled = !canEditAttributes;
					autoVisChk.addEventListener('change', () => {
						postMutation({
							op: 'setAutoVisibility',
							section: sectionName,
							target: item.id,
							autoVisibility: autoVisChk.checked,
						});
					});
					autoVisLbl.append(autoVisChk, document.createTextNode('АВ'));
					const autoPosLbl = element('label', 'cmi-flag-lbl');
					autoPosLbl.title = 'Автоположение';
					autoPosLbl.addEventListener('click', (ev) => ev.stopPropagation());
					const autoPosChk = document.createElement('input');
					autoPosChk.type = 'checkbox';
					autoPosChk.checked = Boolean(item.autoPosition);
					autoPosChk.disabled = !canEditAttributes;
					autoPosChk.addEventListener('change', () => {
						postMutation({
							op: 'setAutoPosition',
							section: sectionName,
							target: item.id,
							autoPosition: autoPosChk.checked,
						});
					});
					autoPosLbl.append(autoPosChk, document.createTextNode('АП'));
					controls.append(grpSel, autoVisLbl, autoPosLbl);
					row.append(controls);
					row.addEventListener('click', () => {
						state.selectedCmi = item.id;
						renderCommandInterface();
						renderPreview();
					});
					grpBox.append(row);
				}
				treeHost.append(grpBox);
			}
		};

		renderSection('Панель навигации', 'navigationPanel', ci.navigationGroups);
		renderSection('Панель действий', 'commandBar', ci.commandBarGroups);
		syncButtons();

		const q = (availSearch ? availSearch.value : '').trim().toLowerCase();
		const rawAvail = ci.availableCommands || [];
		if (rawAvail.length === 0 && !commandInterfaceAvailableLoaded) {
			if (!commandInterfaceAvailableRequested) {
				commandInterfaceAvailableRequested = true;
				vscode.postMessage({ type: 'requestCommandInterfaceAvailable' });
			}
			availHost.append(element('div', 'empty-note', 'Загрузка доступных команд...'));
			return;
		}
		const avail = rawAvail.filter((c) =>
			!q || ((c.title || '') + ' ' + (c.command || '') + ' ' + (c.ownerTitle || '')).toLowerCase().includes(q)
		);
		if (avail.length === 0) {
			availHost.append(element('div', 'empty-note', 'Доступных команд не найдено'));
			return;
		}
		for (const cmd of avail) {
			const row = element('div', 'cmi-avail-row');
			row.append(element('span', 'cmi-row-label', cmd.title || cmd.name || cmd.command));
			row.title = cmd.command;
			if (canEditAttributes) {
				row.draggable = true;
				row.addEventListener('dragstart', (ev) => {
					draggingAvailCmd = cmd;
					if (ev.dataTransfer) {
						ev.dataTransfer.effectAllowed = 'copy';
						ev.dataTransfer.setData('text/plain', cmd.command);
					}
				});
				row.addEventListener('dragend', () => { draggingAvailCmd = null; });
				const addBtn = element('button', 'cfe-action-btn', '+ Добавить');
				addBtn.type = 'button';
				addBtn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					postMutation({
						op: 'add',
						section: cmd.suggestedSection || 'navigationPanel',
						command: cmd.command,
						group: cmd.defaultGroup,
						commandParameter: cmd.recommendedParameter,
					});
				});
				row.append(addBtn);
			}
			availHost.append(row);
		}
	}

	// =========================================================================
	// 3A: Общий редактор отбора СКД и модалка Условного оформления
	// =========================================================================
	function renderDcsFilterEditor(host, filterDto, fieldsList, onChanged) {
		if (!host) { return; }
		host.textContent = '';
		if (!filterDto.items) { filterDto.items = []; }

		const toolbar = element('div', 'ca-filter-toolbar');
		const addCondBtn = element('button', 'data-tool-btn', '+ Условие');
		addCondBtn.type = 'button';
		addCondBtn.addEventListener('click', () => {
			filterDto.items.push({
				kind: 'comparison',
				left: { kind: 'field', value: (fieldsList[0] && fieldsList[0].name) || '' },
				comparisonType: 'Equal',
				right: { kind: 'string', value: '' },
			});
			if (onChanged) { onChanged(); }
			renderDcsFilterEditor(host, filterDto, fieldsList, onChanged);
		});
		const addGrpBtn = element('button', 'data-tool-btn', '+ Группа (И / ИЛИ / НЕ)');
		addGrpBtn.type = 'button';
		addGrpBtn.addEventListener('click', () => {
			filterDto.items.push({
				kind: 'group',
				groupType: 'OrGroup',
				items: [],
			});
			if (onChanged) { onChanged(); }
			renderDcsFilterEditor(host, filterDto, fieldsList, onChanged);
		});
		toolbar.append(addCondBtn, addGrpBtn);
		host.append(toolbar);

		const renderItems = (container, list) => {
			if (!list || list.length === 0) {
				container.append(element('div', 'empty-note', 'Условия отбора не заданы'));
				return;
			}
			list.forEach((node, idx) => {
				if (node.kind === 'group') {
					const gBox = element('div', 'ca-filter-group');
					const gHead = element('div', 'ca-filter-group-head');
					const uChk = document.createElement('input');
					uChk.type = 'checkbox';
					uChk.checked = node.use !== false;
					uChk.addEventListener('change', () => {
						if (uChk.checked) { delete node.use; } else { node.use = false; }
						if (onChanged) { onChanged(); }
					});
					const gSel = document.createElement('select');
					for (const gt of [
						{ v: 'AndGroup', l: 'Группа И' },
						{ v: 'OrGroup', l: 'Группа ИЛИ' },
						{ v: 'NotGroup', l: 'Группа НЕ' },
					]) {
						const o = document.createElement('option');
						o.value = gt.v;
						o.textContent = gt.l;
						gSel.append(o);
					}
					gSel.value = node.groupType || 'AndGroup';
					gSel.addEventListener('change', () => {
						node.groupType = gSel.value;
						if (onChanged) { onChanged(); }
					});
					const subAddBtn = element('button', 'data-tool-btn', '+ Условие');
					subAddBtn.type = 'button';
					subAddBtn.addEventListener('click', () => {
						if (!node.items) { node.items = []; }
						node.items.push({
							kind: 'comparison',
							left: { kind: 'field', value: (fieldsList[0] && fieldsList[0].name) || '' },
							comparisonType: 'Equal',
							right: { kind: 'string', value: '' },
						});
						if (onChanged) { onChanged(); }
						renderDcsFilterEditor(host, filterDto, fieldsList, onChanged);
					});
					const delG = element('button', 'data-tool-btn', '×');
					delG.type = 'button';
					delG.addEventListener('click', () => {
						list.splice(idx, 1);
						if (onChanged) { onChanged(); }
						renderDcsFilterEditor(host, filterDto, fieldsList, onChanged);
					});
					gHead.append(uChk, gSel, subAddBtn, delG);
					gBox.append(gHead);
					renderItems(gBox, node.items || []);
					container.append(gBox);
					return;
				}
				const row = element('div', 'ca-filter-row');
				const useChk = document.createElement('input');
				useChk.type = 'checkbox';
				useChk.checked = node.use !== false;
				useChk.addEventListener('change', () => {
					if (useChk.checked) { delete node.use; } else { node.use = false; }
					if (onChanged) { onChanged(); }
				});
				const leftInp = element('input');
				leftInp.type = 'text';
				leftInp.value = (node.left && typeof node.left === 'object') ? (node.left.value || '') : (node.left || '');
				leftInp.placeholder = 'Левое значение (поле)...';
				leftInp.addEventListener('input', () => {
					node.left = { kind: 'field', value: leftInp.value };
					if (onChanged) { onChanged(); }
				});
				const cmpSel = document.createElement('select');
				for (const ct of CA_COMPARISON_OPTIONS) {
					const o = document.createElement('option');
					o.value = ct;
					o.textContent = CA_COMPARISON_LABELS[ct] || ct;
					cmpSel.append(o);
				}
				cmpSel.value = node.comparisonType || 'Equal';
				cmpSel.addEventListener('change', () => {
					node.comparisonType = cmpSel.value;
					if (onChanged) { onChanged(); }
				});
				const typeSel = document.createElement('select');
				for (const tp of [
					{ v: 'string', l: 'Строка' },
					{ v: 'decimal', l: 'Число' },
					{ v: 'boolean', l: 'Булево' },
					{ v: 'dateTime', l: 'Дата' },
					{ v: 'valueList', l: 'Список' },
				]) {
					const o = document.createElement('option');
					o.value = tp.v;
					o.textContent = tp.l;
					typeSel.append(o);
				}
				const curRight = node.right || { kind: 'string', value: '' };
				const rawRightKind = String(curRight.kind || 'string').replace(/^xs:/, '');
				const curKind = rawRightKind === 'valueList' || rawRightKind === 'list' || Array.isArray(curRight.items)
					? 'valueList'
					: (['string', 'decimal', 'boolean', 'dateTime'].includes(rawRightKind) ? rawRightKind : 'string');
				typeSel.value = curKind;
				const rightInp = element('input');
				rightInp.type = 'text';
				rightInp.value = curKind === 'valueList'
					? (curRight.items || []).map((x) => (x && x.value && typeof x.value === 'object' ? (x.value.value ?? '') : (x?.value ?? x?.presentation ?? ''))).join('; ')
					: (curRight.value !== undefined ? String(curRight.value) : '');
				rightInp.placeholder = 'Правое значение...';
				const syncRight = () => {
					const k = typeSel.value;
					if (k === 'valueList') {
						node.right = {
							kind: 'valueList',
							items: rightInp.value.split(/[;\r\n]+/).map((s) => s.trim()).filter(Boolean).map((s) => ({ value: { kind: 'string', value: s } })),
						};
					} else if (k === 'boolean') {
						node.right = { kind: 'boolean', value: rightInp.value.trim().toLowerCase() === 'true' || rightInp.value.trim() === 'Да' };
					} else if (k === 'decimal') {
						node.right = { kind: 'decimal', value: Number(rightInp.value) || 0 };
					} else {
						node.right = { kind: k, value: rightInp.value };
					}
					if (onChanged) { onChanged(); }
				};
				typeSel.addEventListener('change', syncRight);
				rightInp.addEventListener('input', syncRight);
				const delBtn = element('button', 'data-tool-btn', '×');
				delBtn.type = 'button';
				delBtn.addEventListener('click', () => {
					list.splice(idx, 1);
					if (onChanged) { onChanged(); }
					renderDcsFilterEditor(host, filterDto, fieldsList, onChanged);
				});
				const spacer = element('span');
				row.append(useChk, leftInp, cmpSel, rightInp, typeSel, delBtn, spacer);
				container.append(row);
			});
		};
		renderItems(host, filterDto.items);
	}

	function setUpConditionalAppearanceModal() {
		const modal = document.getElementById('conditionalAppearanceModal');
		const closeBtn = document.getElementById('caCloseBtn');
		const cancelBtn = document.getElementById('caCancelBtn');
		const okBtn = document.getElementById('caOkBtn');
		const statusText = document.getElementById('caStatusText');
		const ruleAddBtn = document.getElementById('caRuleAddBtn');
		const ruleUpBtn = document.getElementById('caRuleUpBtn');
		const ruleDownBtn = document.getElementById('caRuleDownBtn');
		const ruleDelBtn = document.getElementById('caRuleDelBtn');
		const rulesList = document.getElementById('caRulesList');
		const presentationInput = document.getElementById('caRulePresentation');
		const tabAppBtn = document.getElementById('caTabAppearanceBtn');
		const tabFilterBtn = document.getElementById('caTabFilterBtn');
		const tabSelBtn = document.getElementById('caTabSelectionBtn');
		const tabApp = document.getElementById('caTabAppearance');
		const tabFilter = document.getElementById('caTabFilter');
		const tabSel = document.getElementById('caTabSelection');

		let workingDoc = { items: [], source: 'dcssca' };
		let availFields = [];
		let availItems = [];
		let selectedIdx = -1;
		let activeTab = 'appearance';

		const close = () => hideModal(modal);

		const switchCaTab = (tab) => {
			activeTab = tab;
			if (tabAppBtn) { tabAppBtn.classList.toggle('is-active', tab === 'appearance'); }
			if (tabFilterBtn) { tabFilterBtn.classList.toggle('is-active', tab === 'filter'); }
			if (tabSelBtn) { tabSelBtn.classList.toggle('is-active', tab === 'selection'); }
			if (tabApp) { tabApp.classList.toggle('hidden', tab !== 'appearance'); }
			if (tabFilter) { tabFilter.classList.toggle('hidden', tab !== 'filter'); }
			if (tabSel) { tabSel.classList.toggle('hidden', tab !== 'selection'); }
		};

		const renderEditor = () => {
			const rule = selectedIdx >= 0 && selectedIdx < workingDoc.items.length ? workingDoc.items[selectedIdx] : null;
			if (ruleUpBtn) { ruleUpBtn.disabled = !rule || selectedIdx <= 0; }
			if (ruleDownBtn) { ruleDownBtn.disabled = !rule || selectedIdx >= workingDoc.items.length - 1; }
			if (ruleDelBtn) { ruleDelBtn.disabled = !rule; }
			if (presentationInput) {
				presentationInput.disabled = !rule;
				presentationInput.value = rule ? readDcsLocalText(rule.presentation) : '';
			}
			if (!rule) {
				if (tabApp) { tabApp.textContent = ''; tabApp.append(element('div', 'empty-note', 'Выберите или добавьте правило')); }
				if (tabFilter) { tabFilter.textContent = ''; }
				if (tabSel) { tabSel.textContent = ''; }
				return;
			}
			const defaultAppearanceVal = (spec) => {
				if (spec.type === 'boolean') { return { kind: 'boolean', value: true }; }
				if (spec.type === 'color') { return { kind: 'color', value: '#FFF5CC' }; }
				if (spec.type === 'font') {
					return { kind: 'font', faceName: '', height: undefined, bold: false, italic: false, underline: false, strikeout: false };
				}
				return { kind: 'localString', text: '', items: [] };
			};
			// 1. Оформление
			if (tabApp) {
				tabApp.textContent = '';
				const grid = element('div', 'ca-grid');
				if (!rule.appearance) { rule.appearance = []; }
				for (const spec of CA_APPEARANCE_PARAMS) {
					let entry = rule.appearance.find((p) => p.canonicalKey === spec.enKey || p.parameter === spec.key || p.parameter === spec.enKey);
					const lbl = element('span', null, spec.label);
					const chk = document.createElement('input');
					chk.type = 'checkbox';
					chk.checked = Boolean(entry && entry.use !== false);
					const valWrap = element('div');
					const setAppValue = (valObj) => {
						if (!entry) {
							entry = { parameter: spec.key, canonicalKey: spec.enKey, value: valObj };
							rule.appearance.push(entry);
						} else {
							entry.value = valObj;
						}
					};
					const renderControl = () => {
						valWrap.textContent = '';
						const curObj = entry && entry.value ? entry.value : null;
						const curVal = curObj && curObj.value !== undefined ? curObj.value : '';
						if (spec.type === 'boolean') {
							const sel = document.createElement('select');
							for (const opt of [{ v: 'true', l: 'Да' }, { v: 'false', l: 'Нет' }]) {
								const o = document.createElement('option');
								o.value = opt.v;
								o.textContent = opt.l;
								sel.append(o);
							}
							sel.value = curVal === false || curVal === 'false' ? 'false' : 'true';
							sel.disabled = !chk.checked;
							sel.addEventListener('change', () => {
								setAppValue({ kind: 'boolean', value: sel.value === 'true' });
							});
							valWrap.append(sel);
						} else if (spec.type === 'color') {
							const wrap = element('div', 'ca-color-wrap');
							const picker = document.createElement('input');
							picker.type = 'color';
							picker.value = /^#[0-9a-fA-F]{6}$/.test(String(curVal || '')) ? String(curVal) : '#fff5cc';
							picker.disabled = !chk.checked;
							const inp = element('input');
							inp.type = 'text';
							inp.value = curVal ? String(curVal) : '';
							inp.placeholder = '#RRGGBB / style:* / web:*';
							inp.disabled = !chk.checked;
							const presetSel = document.createElement('select');
							presetSel.disabled = !chk.checked;
							for (const p of STYLE_COLOR_PRESETS) {
								const o = document.createElement('option');
								o.value = p;
								o.textContent = p || '— пресет —';
								presetSel.append(o);
							}
							if (STYLE_COLOR_PRESETS.includes(inp.value)) {
								presetSel.value = inp.value;
							}
							picker.addEventListener('input', () => {
								inp.value = picker.value.toUpperCase();
								presetSel.value = '';
								setAppValue({ kind: 'color', value: inp.value });
							});
							inp.addEventListener('input', () => {
								if (/^#[0-9a-fA-F]{6}$/.test(inp.value)) { picker.value = inp.value; }
								presetSel.value = STYLE_COLOR_PRESETS.includes(inp.value) ? inp.value : '';
								setAppValue({ kind: 'color', value: inp.value });
							});
							presetSel.addEventListener('change', () => {
								if (presetSel.value) {
									inp.value = presetSel.value;
									setAppValue({ kind: 'color', value: presetSel.value });
								}
							});
							wrap.append(picker, inp, presetSel);
							valWrap.append(wrap);
						} else if (spec.type === 'font') {
							const wrap = element('div', 'ca-font-wrap');
							const fObj = (curObj && curObj.kind === 'font') ? curObj : {};
							const familyInp = element('input', 'ca-font-family');
							familyInp.type = 'text';
							familyInp.placeholder = 'Шрифт (Arial...)';
							familyInp.value = fObj.faceName || '';
							familyInp.disabled = !chk.checked;
							const sizeInp = element('input', 'ca-font-size');
							sizeInp.type = 'number';
							sizeInp.min = '1';
							sizeInp.max = '96';
							sizeInp.placeholder = 'Размер';
							sizeInp.value = fObj.height !== undefined ? String(fObj.height) : '';
							sizeInp.disabled = !chk.checked;
							const mkFlag = (labelText, checked) => {
								const l = element('label', 'ca-font-flag');
								const c = document.createElement('input');
								c.type = 'checkbox';
								c.checked = Boolean(checked);
								c.disabled = !chk.checked;
								l.append(c, document.createTextNode(labelText));
								return { label: l, input: c };
							};
							const bFlag = mkFlag('Ж', fObj.bold);
							const iFlag = mkFlag('К', fObj.italic);
							const uFlag = mkFlag('Ч', fObj.underline);
							const sFlag = mkFlag('З', fObj.strikeout);
							const syncFont = () => {
								const hNum = Number(sizeInp.value);
								setAppValue({
									...(fObj.ref ? { ref: fObj.ref } : {}),
									...(fObj.fontKind ? { fontKind: fObj.fontKind } : {}),
									...(fObj.scale !== undefined ? { scale: fObj.scale } : {}),
									...(fObj.rawAttributes ? { rawAttributes: fObj.rawAttributes } : {}),
									kind: 'font',
									faceName: familyInp.value.trim() || undefined,
									height: sizeInp.value !== '' && Number.isFinite(hNum) && hNum > 0 ? hNum : undefined,
									bold: bFlag.input.checked,
									italic: iFlag.input.checked,
									underline: uFlag.input.checked,
									strikeout: sFlag.input.checked,
								});
							};
							familyInp.addEventListener('input', syncFont);
							sizeInp.addEventListener('input', syncFont);
							bFlag.input.addEventListener('change', syncFont);
							iFlag.input.addEventListener('change', syncFont);
							uFlag.input.addEventListener('change', syncFont);
							sFlag.input.addEventListener('change', syncFont);
							wrap.append(familyInp, sizeInp, bFlag.label, iFlag.label, uFlag.label, sFlag.label);
							valWrap.append(wrap);
						} else {
							const inp = element('input');
							inp.type = 'text';
							inp.value = readDcsLocalText(curObj);
							inp.disabled = !chk.checked;
							inp.addEventListener('input', () => {
								const ls = writeDcsLocalString(inp.value);
								setAppValue({ kind: 'localString', text: ls.text, items: ls.items });
							});
							valWrap.append(inp);
						}
					};
					chk.addEventListener('change', () => {
						if (chk.checked) {
							if (!entry) {
								entry = {
									parameter: spec.key,
									canonicalKey: spec.enKey,
									value: defaultAppearanceVal(spec),
								};
								rule.appearance.push(entry);
							} else {
								delete entry.use;
							}
						} else if (entry) {
							const i = rule.appearance.indexOf(entry);
							if (i >= 0) { rule.appearance.splice(i, 1); }
							entry = null;
						}
						renderControl();
					});
					renderControl();
					grid.append(lbl, chk, valWrap);
				}
				tabApp.append(grid);
			}
			// 2. Условие (Отбор)
			if (tabFilter) {
				if (!rule.filter) { rule.filter = { items: [] }; }
				renderDcsFilterEditor(tabFilter, rule.filter, availFields, () => {});
			}
			// 3. Оформляемые поля
			if (tabSel) {
				tabSel.textContent = '';
				if (!rule.selection) { rule.selection = []; }
				const list = element('div', 'ca-selection-list');
				const allTargets = [];
				const seenT = new Set();
				for (const it of availItems) {
					if (it.name && !seenT.has(it.name)) {
						seenT.add(it.name);
						allTargets.push({ name: it.name, label: it.label || it.name });
					}
				}
				for (const f of availFields) {
					if (f.name && !seenT.has(f.name)) {
						seenT.add(f.name);
						allTargets.push({ name: f.name, label: f.label || f.name });
					}
				}
				for (const s of rule.selection) {
					if (s.field && !seenT.has(s.field)) {
						seenT.add(s.field);
						allTargets.push({ name: s.field, label: s.field });
					}
				}
				if (allTargets.length === 0) {
					list.append(element('div', 'empty-note', 'Нет доступных элементов или полей'));
				}
				for (const target of allTargets) {
					const lbl = element('label', 'te-check-label');
					const chk = document.createElement('input');
					chk.type = 'checkbox';
					chk.checked = rule.selection.some((s) => s.field === target.name && s.use !== false);
					chk.addEventListener('change', () => {
						const existingIdx = rule.selection.findIndex((s) => s.field === target.name);
						if (chk.checked) {
							if (existingIdx >= 0) {
								delete rule.selection[existingIdx].use;
							} else {
								rule.selection.push({ field: target.name });
							}
						} else if (existingIdx >= 0) {
							rule.selection.splice(existingIdx, 1);
						}
					});
					lbl.append(chk, element('span', null, target.label));
					list.append(lbl);
				}
				tabSel.append(list);
			}
		};

		const renderRulesList = () => {
			if (!rulesList) { return; }
			rulesList.textContent = '';
			if (workingDoc.items.length === 0) {
				rulesList.append(element('div', 'empty-note', 'Правил условного оформления нет'));
				renderEditor();
				return;
			}
			workingDoc.items.forEach((rule, idx) => {
				const row = element('div', 'ca-rule-row' + (idx === selectedIdx ? ' is-selected' : ''));
				const chk = document.createElement('input');
				chk.type = 'checkbox';
				chk.checked = rule.use !== false;
				chk.addEventListener('click', (ev) => ev.stopPropagation());
				chk.addEventListener('change', () => {
					if (chk.checked) { delete rule.use; } else { rule.use = false; }
				});
				const txt = element('span', 'cmi-row-label', readDcsLocalText(rule.presentation) || ('Правило ' + (idx + 1)));
				row.append(chk, txt);
				row.addEventListener('click', () => {
					selectedIdx = idx;
					renderRulesList();
				});
				rulesList.append(row);
			});
			renderEditor();
		};

		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (tabAppBtn) { tabAppBtn.addEventListener('click', () => switchCaTab('appearance')); }
		if (tabFilterBtn) { tabFilterBtn.addEventListener('click', () => switchCaTab('filter')); }
		if (tabSelBtn) { tabSelBtn.addEventListener('click', () => switchCaTab('selection')); }
		if (presentationInput) {
			presentationInput.addEventListener('input', () => {
				if (selectedIdx >= 0 && selectedIdx < workingDoc.items.length) {
					workingDoc.items[selectedIdx].presentation = writeDcsLocalString(presentationInput.value);
					const rows = rulesList ? rulesList.querySelectorAll('.ca-rule-row .cmi-row-label') : [];
					if (rows[selectedIdx]) {
						rows[selectedIdx].textContent = presentationInput.value || ('Правило ' + (selectedIdx + 1));
					}
				}
			});
		}
		if (ruleAddBtn) {
			ruleAddBtn.addEventListener('click', () => {
				workingDoc.items.push({
					presentation: writeDcsLocalString('Новое правило ' + (workingDoc.items.length + 1)),
					selection: [],
					filter: { items: [] },
					appearance: [],
				});
				selectedIdx = workingDoc.items.length - 1;
				renderRulesList();
			});
		}
		if (ruleUpBtn) {
			ruleUpBtn.addEventListener('click', () => {
				if (selectedIdx > 0) {
					const tmp = workingDoc.items[selectedIdx - 1];
					workingDoc.items[selectedIdx - 1] = workingDoc.items[selectedIdx];
					workingDoc.items[selectedIdx] = tmp;
					selectedIdx -= 1;
					renderRulesList();
				}
			});
		}
		if (ruleDownBtn) {
			ruleDownBtn.addEventListener('click', () => {
				if (selectedIdx >= 0 && selectedIdx + 1 < workingDoc.items.length) {
					const tmp = workingDoc.items[selectedIdx + 1];
					workingDoc.items[selectedIdx + 1] = workingDoc.items[selectedIdx];
					workingDoc.items[selectedIdx] = tmp;
					selectedIdx += 1;
					renderRulesList();
				}
			});
		}
		if (ruleDelBtn) {
			ruleDelBtn.addEventListener('click', () => {
				if (selectedIdx >= 0 && selectedIdx < workingDoc.items.length) {
					workingDoc.items.splice(selectedIdx, 1);
					selectedIdx = Math.min(selectedIdx, workingDoc.items.length - 1);
					renderRulesList();
				}
			});
		}
		if (okBtn) {
			okBtn.addEventListener('click', () => {
				if (statusText) { statusText.textContent = 'Сохранение...'; }
				vscode.postMessage({ type: 'saveConditionalAppearance', conditionalAppearance: workingDoc });
			});
		}
		if (modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}

		return {
			open: (payload) => {
				const p = payload || {};
				const doc = p.document || { items: [], source: 'dcssca' };
				workingDoc = JSON.parse(JSON.stringify(doc));
				if (!Array.isArray(workingDoc.items)) { workingDoc.items = []; }
				availFields = Array.isArray(p.fields) ? p.fields : [];
				availItems = Array.isArray(p.itemNames) ? p.itemNames : [];
				const reqIdx = typeof p.ruleIndex === 'number' ? p.ruleIndex : 0;
				selectedIdx = workingDoc.items.length > 0 ? Math.max(0, Math.min(reqIdx, workingDoc.items.length - 1)) : -1;
				if (statusText) { statusText.textContent = ''; }
				switchCaTab('appearance');
				renderRulesList();
				showModal(modal);
			},
			onSaved: (res) => {
				if (res && res.ok) {
					close();
				} else if (statusText) {
					statusText.textContent = (res && res.error) || 'Ошибка сохранения';
				}
			},
		};
	}

	vscode.postMessage({ type: 'ready' });
})();
