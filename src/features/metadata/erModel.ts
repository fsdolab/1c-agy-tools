/**
 * Чистая модель предметной области ER-графа метаданных 1С (Pure-Node, 0 импортов `vscode`).
 *
 * Объединяет:
 * - IR-контракты графа, scope и экспорта (`ErNode`, `ErEdge`, `ErGraph`, `ErScope`, `ErSubgraph`);
 * - контракты иерархической раскладки и геометрии (`ErLayoutResult`, `NodeBox`, `boxExit`);
 * - выборку подграфа с обходом N-hop (`buildSubgraph`, `neighboursOf`, `nodesInSubsystem`);
 * - человекочитаемые русские метки типов объектов и видов связей, разбор `via`;
 * - WCAG-движок палитры и тем для `<canvas>` и SVG (`buildErThemePalette`, `nodeColors`);
 * - DTO-контракт сообщений host ↔ webview (`erStudioPanel.ts` ↔ `er-studio.js`).
 *
 * @module metadata/erModel
 */

// ── IR и Scope типы ──────────────────────────────────────────────────────────

/** Стабильные id видов связи между объектами метаданных (`ErRelationKind`). */
export type ErRelationKind =
	| 'catalogOwners'
	| 'typeComposite'
	| 'documentPostingRegisters'
	| 'documentBasedOn'
	| 'registerDimensionType'
	| 'registerResourceType'
	| 'subsystemMembership'
	| 'subsystemNesting'
	| 'sequenceDocuments'
	| 'sequenceRegisters'
	| 'filterCriterionType'
	| 'filterCriterionContent'
	| 'documentJournalEntries'
	| 'functionalOptionLocation'
	| 'functionalOptionAffected'
	| 'fopUseBinding'
	| 'roleObjectRights'
	| 'exchangePlanContent'
	| 'commonAttributeUsage'
	| 'subscriptionSource'
	| 'subscriptionHandler'
	| 'scheduledJobHandler'
	| 'commandParameterType'
	| 'registerChartOfAccounts'
	| 'registerChartOfCalculationTypes'
	| 'chartOfAccountsExtDimensions'
	| 'characteristicExtValues';

/** Поддерживаемые форматы экспорта диаграммы. */
export type ErExportFormat = 'mermaid' | 'svg' | 'png' | 'drawio';

/** Виды scope (область) построения графа. */
export type ErScopeKind = 'object' | 'subsystem' | 'selection' | 'all';

/** Узел графа: объект метаданных. */
export interface ErNode {
	readonly key: string;
	readonly objectType: string;
	readonly name: string;
	readonly synonym: string;
	readonly sourceId: string;
	readonly relativePath: string;
	readonly subsystemKeys: readonly string[];
	readonly partial: boolean;
}

/** Ребро: типизированная связь от source к target. */
export interface ErEdge {
	readonly sourceKey: string;
	readonly targetKey: string;
	readonly kind: ErRelationKind | string;
	readonly cardinality: string;
	readonly via: readonly string[];
}

/** Полный граф метаданных проекта. */
export interface ErGraph {
	readonly projectRoot: string;
	readonly mainSchemaVersion: string;
	readonly mainSchemaVersionFlag: string;
	readonly nodeCount: number;
	readonly edgeCount: number;
	readonly nodes: readonly ErNode[];
	readonly edges: readonly ErEdge[];
}

/** Параметры выборки подграфа для отображения/экспорта. */
export interface ErScope {
	readonly kind: ErScopeKind;
	readonly label: string;
	/** Стартовые ключи (объекты метаданных). При scope=all — игнорируется. */
	readonly seeds: readonly string[];
	/** Глубина расширения соседей (N-hop). 0 — только seeds, без расширения. */
	readonly hops: number;
	/** Фильтр по типам объектов; пусто — все. */
	readonly objectTypes: readonly string[];
	/** Фильтр по видам связи; null — все виды; пустой массив — скрыть все. */
	readonly relationKinds: readonly string[] | null;
}

/** Подграф (IR), пригодный для отрисовки и экспорта. */
export interface ErSubgraph {
	readonly nodes: readonly ErNode[];
	readonly edges: readonly ErEdge[];
}

/** Запрос на экспорт диаграммы. */
export interface ErExportRequest {
	readonly subgraph: ErSubgraph;
	readonly scope: ErScope;
	readonly generatedAtIso: string;
}

/** Результат экспорта (готов к записи в файл). */
export interface ErExportResult {
	readonly fileExtension: string;
	readonly content: string | Uint8Array;
}

/** Лёгкий каталог объектов проекта для quick-pick и комбо-поиска. */
export interface ErCatalogEntry {
	readonly key: string;
	readonly objectType: string;
	readonly name: string;
	readonly synonym: string;
}

/** Параметры отображения меток узлов на схеме. */
export interface ErNodeLabelOptions {
	/** Показывать тип объекта метаданных первой строкой. */
	readonly showType: boolean;
	/** Показывать имя (идентификатор) объекта. */
	readonly showName: boolean;
	/** Показывать синоним объекта. */
	readonly showSynonym: boolean;
}

// ── Геометрия и контракты раскладки ──────────────────────────────────────────

/** Прямоугольник узла в координатах диаграммы. */
export interface NodeBox {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

/**
 * Точка, где луч из центра прямоугольника к другой точке выходит за его край.
 *
 * @param box Прямоугольник узла
 * @param toward Точка, куда смотрит луч
 */
export function boxExit(box: NodeBox, toward: { readonly x: number; readonly y: number }): { x: number; y: number } {
	const cx = box.x + box.width / 2;
	const cy = box.y + box.height / 2;
	const dx = toward.x - cx;
	const dy = toward.y - cy;
	if (dx === 0 && dy === 0) {
		return { x: cx, y: cy };
	}
	const scale = Math.min(
		dx === 0 ? Infinity : box.width / 2 / Math.abs(dx),
		dy === 0 ? Infinity : box.height / 2 / Math.abs(dy)
	);
	return { x: cx + dx * Math.min(scale, 1), y: cy + dy * Math.min(scale, 1) };
}

/** 2D точка в мировых координатах схемы. */
export interface ErLayoutPoint {
	readonly x: number;
	readonly y: number;
}

/** Размещённый узел в иерархической раскладке. */
export interface ErLayoutNode {
	readonly key: string;
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	readonly layer: number;
	readonly order: number;
	readonly isSeed: boolean;
	readonly label: string;
}

/** Размещённое ребро с ломаной/кривой точками маршрута и позицией метки. */
export interface ErLayoutEdge {
	readonly sourceKey: string;
	readonly targetKey: string;
	readonly kind: string;
	readonly cardinality: string;
	readonly via: readonly string[];
	readonly points: readonly ErLayoutPoint[];
	readonly labelPos?: ErLayoutPoint;
	readonly label: string;
}

/** Полный результат иерархической раскладки Sugiyama. */
export interface ErLayoutResult {
	readonly nodes: readonly ErLayoutNode[];
	readonly edges: readonly ErLayoutEdge[];
	readonly bounds: {
		readonly minX: number;
		readonly minY: number;
		readonly width: number;
		readonly height: number;
	};
	readonly durationMs: number;
}

// ── Выборка подграфа и фильтрация ────────────────────────────────────────────

/**
 * Возвращает подграф по выбранному scope (поддерживает N-hop BFS в обе стороны).
 *
 * Шаги:
 * 1. По seeds выбираем стартовое множество узлов; для scope=all берём все узлы.
 * 2. Раскручиваем N-hop-соседей (учитываем рёбра в обе стороны и фильтр relationKinds).
 * 3. Фильтруем узлы по objectTypes и сортируем детерминированно.
 * 4. Фильтруем рёбра: оба конца должны быть в выбранных узлах + допустимые relationKinds.
 */
export function buildSubgraph(graph: ErGraph, scope: ErScope): ErSubgraph {
	const allowedKinds = scope.relationKinds === null ? null : new Set(scope.relationKinds);
	const allowedTypes = scope.objectTypes.length === 0 ? null : new Set(scope.objectTypes);

	const nodeByKey = new Map<string, ErNode>();
	for (const node of graph.nodes) {
		nodeByKey.set(node.key, node);
	}

	const adjacency = new Map<string, ErEdge[]>();
	for (const edge of graph.edges) {
		if (allowedKinds && !allowedKinds.has(edge.kind)) {
			continue;
		}
		let fromList = adjacency.get(edge.sourceKey);
		if (!fromList) {
			fromList = [];
			adjacency.set(edge.sourceKey, fromList);
		}
		fromList.push(edge);
		let toList = adjacency.get(edge.targetKey);
		if (!toList) {
			toList = [];
			adjacency.set(edge.targetKey, toList);
		}
		toList.push(edge);
	}

	const selected = new Set<string>();
	if (scope.kind === 'all' || scope.seeds.length === 0) {
		for (const node of graph.nodes) {
			selected.add(node.key);
		}
	} else {
		for (const seed of scope.seeds) {
			if (nodeByKey.has(seed)) {
				selected.add(seed);
			}
		}
		const hops = Math.max(0, scope.hops | 0);
		let frontier = new Set(selected);
		for (let depth = 0; depth < hops; depth += 1) {
			const next = new Set<string>();
			for (const key of frontier) {
				const edges = adjacency.get(key) ?? [];
				for (const edge of edges) {
					const other = edge.sourceKey === key ? edge.targetKey : edge.sourceKey;
					if (!selected.has(other) && nodeByKey.has(other)) {
						selected.add(other);
						next.add(other);
					}
				}
			}
			if (next.size === 0) {
				break;
			}
			frontier = next;
		}
	}

	const filteredNodes: ErNode[] = [];
	for (const key of selected) {
		const node = nodeByKey.get(key);
		if (!node) {
			continue;
		}
		if (allowedTypes && !allowedTypes.has(node.objectType)) {
			continue;
		}
		filteredNodes.push(node);
	}
	filteredNodes.sort((a, b) => a.key.localeCompare(b.key, 'ru'));

	const finalKeys = new Set(filteredNodes.map((n) => n.key));
	const filteredEdges: ErEdge[] = [];
	for (const edge of graph.edges) {
		if (!finalKeys.has(edge.sourceKey) || !finalKeys.has(edge.targetKey)) {
			continue;
		}
		if (allowedKinds && !allowedKinds.has(edge.kind)) {
			continue;
		}
		filteredEdges.push(edge);
	}

	return { nodes: filteredNodes, edges: filteredEdges };
}

/** Входящие и исходящие рёбра для заданного объекта. */
export function neighboursOf(graph: ErGraph, key: string): { incoming: ErEdge[]; outgoing: ErEdge[] } {
	const incoming: ErEdge[] = [];
	const outgoing: ErEdge[] = [];
	for (const edge of graph.edges) {
		if (edge.sourceKey === key) {
			outgoing.push(edge);
		}
		if (edge.targetKey === key) {
			incoming.push(edge);
		}
	}
	return { incoming, outgoing };
}

/** Все объекты, входящие в подсистему (по {@code subsystemKeys} узла). */
export function nodesInSubsystem(graph: ErGraph, subsystemKey: string): ErNode[] {
	const out: ErNode[] = [];
	for (const node of graph.nodes) {
		if (node.subsystemKeys.includes(subsystemKey)) {
			out.push(node);
		}
	}
	return out;
}

/** Уникальные виды связи, встретившиеся в графе. */
export function listRelationKinds(graph: ErGraph): string[] {
	const set = new Set<string>();
	for (const edge of graph.edges) {
		set.add(edge.kind);
	}
	return Array.from(set).sort((a, b) => a.localeCompare(b));
}

/** Уникальные типы объектов в графе. */
export function listObjectTypes(graph: ErGraph): string[] {
	const set = new Set<string>();
	for (const node of graph.nodes) {
		set.add(node.objectType);
	}
	return Array.from(set).sort((a, b) => a.localeCompare(b));
}

// ── Метки объектов и связей, группы, разбор via ──────────────────────────────

/** Короткие русские названия типов объектов метаданных. */
export const OBJECT_TYPE_LABELS: Readonly<Record<string, string>> = {
	Configuration: 'Конфигурация',
	Catalog: 'Справочник',
	Document: 'Документ',
	DocumentJournal: 'ЖурналДок',
	Enum: 'Перечисление',
	Subsystem: 'Подсистема',
	ExchangePlan: 'ПланОбмена',
	FilterCriterion: 'КритерийОтбора',
	ChartOfCharacteristicTypes: 'ПВХ',
	ChartOfAccounts: 'ПС',
	ChartOfCalculationTypes: 'ПВР',
	InformationRegister: 'РС',
	AccumulationRegister: 'РН',
	AccountingRegister: 'РБ',
	CalculationRegister: 'РР',
	BusinessProcess: 'Бизнес-процесс',
	Task: 'Задача',
	Constant: 'Константа',
	CommonModule: 'ОбщийМодуль',
	CommonAttribute: 'ОбщийРеквизит',
	CommonForm: 'ОбщаяФорма',
	CommonCommand: 'ОбщаяКоманда',
	CommandGroup: 'ГруппаКоманд',
	CommonTemplate: 'ОбщийМакет',
	CommonPicture: 'Картинка',
	SessionParameter: 'ПарамСеанса',
	Role: 'Роль',
	Report: 'Отчёт',
	DataProcessor: 'Обработка',
	FunctionalOption: 'ФО',
	FunctionalOptionsParameter: 'ПарамФО',
	DefinedType: 'ОпрТип',
	Sequence: 'Последовательность',
	EventSubscription: 'Подписка',
	ScheduledJob: 'РегЗадание',
	WebService: 'Веб-сервис',
	HTTPService: 'HTTP-сервис',
	WSReference: 'WSСсылка',
	XDTOPackage: 'Пакет XDTO',
	Language: 'Язык',
	DocumentNumerator: 'НумераторДок',
	ExternalDataSource: 'ВнешнИсточник',
	Style: 'Стиль',
	StyleItem: 'ЭлемСтиля',
	PaletteColor: 'ЦветПалитры',
	SettingsStorage: 'ХранНастроек',
	Bot: 'Бот',
	Interface: 'Интерфейс',
	ExternalReport: 'ВнешнОтчёт',
	ExternalDataProcessor: 'ВнешнОбработка',
};

export function objectTypeLabel(objectType: string): string {
	return OBJECT_TYPE_LABELS[objectType] ?? objectType;
}

/** Человекочитаемые русские названия видов связей ER-графа. */
export const RELATION_LABELS: Readonly<Record<string, string>> = {
	catalogOwners: 'Владелец',
	typeComposite: 'Тип',
	documentPostingRegisters: 'Движение по регистру',
	documentBasedOn: 'На основании',
	registerDimensionType: 'Тип измерения',
	registerResourceType: 'Тип ресурса',
	subsystemMembership: 'В подсистеме',
	subsystemNesting: 'Вложенная подсистема',
	sequenceDocuments: 'Документ последовательности',
	sequenceRegisters: 'Регистр последовательности',
	filterCriterionType: 'Тип критерия отбора',
	filterCriterionContent: 'Состав критерия отбора',
	documentJournalEntries: 'Журнал документов',
	functionalOptionLocation: 'Хранилище ФО',
	functionalOptionAffected: 'Управляется ФО',
	fopUseBinding: 'Параметр ФО',
	roleObjectRights: 'Права роли',
	exchangePlanContent: 'Состав плана обмена',
	commonAttributeUsage: 'Охватывает объект',
	commandParameterType: 'Тип параметра команды',
	registerChartOfAccounts: 'План счетов регистра',
	registerChartOfCalculationTypes: 'План видов расчётов регистра',
	chartOfAccountsExtDimensions: 'Виды субконто',
	characteristicExtValues: 'Значения характеристик',
	subscriptionSource: 'Источник подписки',
	subscriptionHandler: 'Обработчик подписки',
	scheduledJobHandler: 'Обработчик задания',
};

/** Группа видов связей для отображения в панели фильтров. */
export interface RelationGroup {
	readonly label: string;
	readonly kinds: readonly string[];
}

/** Логические группы видов связей — отображаются как заголовки разделов в панели фильтров. */
export const RELATION_GROUPS: readonly RelationGroup[] = [
	{
		label: 'Типы и реквизиты',
		kinds: ['typeComposite', 'commonAttributeUsage', 'commandParameterType'],
	},
	{
		label: 'Подсистемы',
		kinds: ['subsystemMembership', 'subsystemNesting'],
	},
	{
		label: 'Права и обмен',
		kinds: ['roleObjectRights', 'exchangePlanContent'],
	},
	{
		label: 'Подписки и задания',
		kinds: ['subscriptionSource', 'subscriptionHandler', 'scheduledJobHandler'],
	},
	{
		label: 'Документы и справочники',
		kinds: [
			'catalogOwners',
			'documentBasedOn',
			'documentPostingRegisters',
			'documentJournalEntries',
			'chartOfAccountsExtDimensions',
			'characteristicExtValues',
		],
	},
	{
		label: 'Регистры и последовательности',
		kinds: [
			'registerDimensionType',
			'registerResourceType',
			'registerChartOfAccounts',
			'registerChartOfCalculationTypes',
			'sequenceDocuments',
			'sequenceRegisters',
		],
	},
	{
		label: 'Отборы и функциональные опции',
		kinds: [
			'filterCriterionContent',
			'filterCriterionType',
			'functionalOptionAffected',
			'functionalOptionLocation',
			'fopUseBinding',
		],
	},
];

/** Элемент сгруппированного списка: либо заголовок группы, либо вид связи. */
export type GroupedRelationItem =
	| { readonly type: 'header'; readonly label: string }
	| { readonly type: 'kind'; readonly kind: string };

/**
 * Раскладывает набор доступных видов связей по группам {@link RELATION_GROUPS}.
 */
export function groupRelationKinds(available: readonly string[]): GroupedRelationItem[] {
	const availableSet = new Set(available);
	const result: GroupedRelationItem[] = [];
	const placed = new Set<string>();

	for (const group of RELATION_GROUPS) {
		const inGroup = group.kinds.filter((k) => availableSet.has(k));
		if (inGroup.length === 0) {
			continue;
		}
		result.push({ type: 'header', label: group.label });
		for (const kind of inGroup) {
			result.push({ type: 'kind', kind });
			placed.add(kind);
		}
	}

	const rest = [...available].filter((k) => !placed.has(k)).sort((a, b) => a.localeCompare(b, 'ru'));
	for (const kind of rest) {
		result.push({ type: 'kind', kind });
	}

	return result;
}

/** Приоритетный порядок видов связей в фильтре — производный от {@link RELATION_GROUPS}. */
export const RELATION_SORT_ORDER: readonly string[] = RELATION_GROUPS.flatMap((g) => g.kinds);

/** Возвращает читаемое русское название вида связи, либо исходный идентификатор. */
export function relationLabel(kind: string): string {
	return RELATION_LABELS[kind] ?? kind;
}

/**
 * Сортирует виды связей по логическому порядку {@link RELATION_SORT_ORDER}.
 */
export function sortRelationKinds(kinds: readonly string[]): string[] {
	const orderIndex = new Map(RELATION_SORT_ORDER.map((k, i) => [k, i]));
	return [...kinds].sort((a, b) => {
		const ia = orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER;
		const ib = orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER;
		if (ia !== ib) {
			return ia - ib;
		}
		return a.localeCompare(b, 'ru');
	});
}

/**
 * Разбирает путь из поля {@code via} и возвращает короткое имя атрибута/измерения.
 */
export function humanVia(viaPath: string): string | null {
	if (
		/^(content|rights|owners|use|documents|registerRecords|basedOn|registeredDocuments|childObjects|source|commandParameterType|subsystems)\[/.test(
			viaPath
		)
	) {
		return null;
	}
	if (
		viaPath === 'location' ||
		viaPath === 'handler' ||
		viaPath === 'methodName' ||
		viaPath === 'chartOfAccounts' ||
		viaPath === 'chartOfCalculationTypes' ||
		viaPath === 'extDimensionTypes' ||
		viaPath === 'characteristicExtValues' ||
		viaPath === 'Rights.rights' ||
		viaPath === 'owners' ||
		viaPath === 'basedOn' ||
		viaPath === 'registerRecords' ||
		viaPath === 'registeredDocuments' ||
		viaPath === 'documents' ||
		viaPath === 'type' ||
		viaPath === 'content' ||
		viaPath === 'source'
	) {
		return null;
	}
	const attrMatch = /^attributes\.([^.[]+)\./.exec(viaPath);
	if (attrMatch) {
		return attrMatch[1];
	}
	const tsAttrMatch = /^tabularSections\.([^.[]+)\.attributes\.([^.[]+)\./.exec(viaPath);
	if (tsAttrMatch) {
		return `${tsAttrMatch[1]}.${tsAttrMatch[2]}`;
	}
	const dimMatch = /^dimensions\.([^.[]+)\./.exec(viaPath);
	if (dimMatch) {
		return dimMatch[1];
	}
	const resMatch = /^resources\.([^.[]+)\./.exec(viaPath);
	if (resMatch) {
		return resMatch[1];
	}
	const colMatch = /^columns\.([^.[]+)\./.exec(viaPath);
	if (colMatch) {
		return colMatch[1];
	}
	const addrMatch = /^addressingAttributes\.([^.[]+)\./.exec(viaPath);
	if (addrMatch) {
		return addrMatch[1];
	}
	// Совместимость со старым форматом Attribute.Name / TabularSection.Ts.Attr
	const legacyAttr = /^Attribute\.(.+)$/.exec(viaPath);
	if (legacyAttr) {
		return legacyAttr[1];
	}
	const legacyTs = /^TabularSection\.(.+)$/.exec(viaPath);
	if (legacyTs) {
		return legacyTs[1];
	}
	const legacyDim = /^Dimension\.(.+)$/.exec(viaPath);
	if (legacyDim) {
		return legacyDim[1];
	}
	const legacyRes = /^Resource\.(.+)$/.exec(viaPath);
	if (legacyRes) {
		return legacyRes[1];
	}
	return null;
}

const DEFAULT_NODE_LABEL_OPTIONS: ErNodeLabelOptions = {
	showType: false,
	showName: true,
	showSynonym: false,
};

/** Формирует многострочную подпись узла для канваса/SVG. */
export function formatErNodeLabel(node: ErNode, opts: ErNodeLabelOptions = DEFAULT_NODE_LABEL_OPTIONS): string {
	const lines: string[] = [];
	if (opts.showType) {
		lines.push(objectTypeLabel(node.objectType));
	}
	if (opts.showName) {
		lines.push(node.name);
	}
	if (opts.showSynonym && node.synonym) {
		lines.push(node.synonym);
	}
	return lines.join('\n') || node.name;
}

/** Формирует подпись ребра (вид связи + имена реквизитов через `humanVia`). */
export function formatErEdgeLabel(edge: ErEdge, showVia = true): string {
	const label = relationLabel(edge.kind);
	if (!showVia) {
		return label;
	}
	const parts: string[] = [];
	for (const v of edge.via) {
		const h = humanVia(v);
		if (h && !parts.includes(h)) {
			parts.push(h);
		}
	}
	if (parts.length === 0) {
		return label;
	}
	const head = parts.slice(0, 3).join(', ');
	const more = parts.length > 3 ? ', …' : '';
	return `${label}\n${head}${more}`;
}

// ── WCAG-движок цветов и тем ─────────────────────────────────────────────────

export interface Rgb {
	readonly r: number;
	readonly g: number;
	readonly b: number;
	readonly a: number;
}

export type ThemeKind = 'dark' | 'light' | 'high-contrast' | 'high-contrast-light';

/** Цвета темы, от которых строится оформление схемы. */
export interface ErTheme {
	readonly kind: ThemeKind;
	readonly background: Rgb;
	readonly foreground: Rgb;
	readonly muted: Rgb;
	readonly seed: Rgb;
	readonly selected: Rgb;
	readonly fontFamily: string;
}

/** Цвета узла одного вида объектов. */
export interface NodeColors {
	readonly fill: string;
	readonly border: string;
	readonly text: string;
}

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i;

/** Разбирает цвет CSS в записи `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` или `rgba()`. */
export function parseColor(value: string): Rgb | undefined {
	const text = value.trim();
	const hex = HEX.exec(text);
	if (hex) {
		const digits = hex[1].length <= 4 ? [...hex[1]].map((d) => d + d).join('') : hex[1];
		const channel = (i: number): number => Number.parseInt(digits.slice(i * 2, i * 2 + 2), 16);
		return { r: channel(0), g: channel(1), b: channel(2), a: digits.length === 8 ? channel(3) / 255 : 1 };
	}
	const rgb = RGB.exec(text);
	if (rgb) {
		const alpha =
			rgb[4] === undefined
				? 1
				: rgb[4].endsWith('%')
					? Number.parseFloat(rgb[4]) / 100
					: Number.parseFloat(rgb[4]);
		return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: Math.min(1, Math.max(0, alpha)) };
	}
	return undefined;
}

/** Смешивает два цвета: доля первого `share`, остальное второй. */
export function mix(first: Rgb, second: Rgb, share: number): Rgb {
	const blend = (a: number, b: number): number => a * share + b * (1 - share);
	return { r: blend(first.r, second.r), g: blend(first.g, second.g), b: blend(first.b, second.b), a: 1 };
}

/** Непрозрачный цвет: полупрозрачный накладывается на фон. */
export function opaque(color: Rgb, background: Rgb): Rgb {
	return color.a >= 1 ? color : mix(color, background, color.a);
}

function luminance(color: Rgb): number {
	const linear = (channel: number): number => {
		const c = channel / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

/** Контраст двух цветов по WCAG: от 1 до 21. */
export function contrast(first: Rgb, second: Rgb): number {
	const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
	return (light + 0.05) / (dark + 0.05);
}

function rounded(color: Rgb): Rgb {
	const channel = (value: number): number => Math.round(Math.min(255, Math.max(0, value)));
	return { r: channel(color.r), g: channel(color.g), b: channel(color.b), a: color.a };
}

/** Цвет в записи `rgb()`, пригодной для `<canvas>` и SVG без `var(...)`. */
export function toCss(color: Rgb): string {
	const { r, g, b } = rounded(color);
	return `rgb(${r}, ${g}, ${b})`;
}

export const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: Rgb = { r: 0, g: 0, b: 0, a: 1 };

const MIN_TEXT_CONTRAST = 4.5;
const MIN_LINE_CONTRAST = 3;

const TINT: Readonly<Record<ThemeKind, number>> = {
	dark: 0.28,
	light: 0.18,
	'high-contrast': 0.18,
	'high-contrast-light': 0.1,
};

/** Высококонтрастная тема, светлая или тёмная. */
export function isHighContrast(theme: ErTheme): boolean {
	return theme.kind === 'high-contrast' || theme.kind === 'high-contrast-light';
}

/** Цвет линии или рамки, заметный на фоне схемы (`contrast >= 3`). */
export function lineColor(color: Rgb, theme: ErTheme): Rgb {
	for (let share = 1; share > 0; share -= 0.05) {
		const candidate = rounded(mix(color, theme.foreground, share));
		if (contrast(candidate, theme.background) >= MIN_LINE_CONTRAST) {
			return candidate;
		}
	}
	return theme.foreground;
}

/** Цвет вида объектов или связей, заметный на фоне темы. */
export function accentColor(accent: string, theme: ErTheme): Rgb {
	return lineColor(parseColor(accent) ?? theme.muted, theme);
}

/** Цвета узла: заливка, рамка и контрастная подпись (`contrast >= 4.5`). */
export function nodeColors(accent: string, theme: ErTheme): NodeColors {
	const fill = mix(parseColor(accent) ?? theme.muted, theme.background, TINT[theme.kind]);
	let text = theme.foreground;
	if (contrast(text, fill) < MIN_TEXT_CONTRAST) {
		text = contrast(BLACK, fill) >= contrast(WHITE, fill) ? BLACK : WHITE;
	}
	return { fill: toCss(fill), border: toCss(accentColor(accent, theme)), text: toCss(text) };
}

/** Вид темы по атрибуту `data-vscode-theme-kind` или яркости фона. */
export function themeKind(attribute: string | undefined, background: Rgb): ThemeKind {
	switch (attribute) {
		case 'vscode-light':
			return 'light';
		case 'vscode-dark':
			return 'dark';
		case 'vscode-high-contrast':
			return 'high-contrast';
		case 'vscode-high-contrast-light':
			return 'high-contrast-light';
		default:
			return luminance(background) > 0.5 ? 'light' : 'dark';
	}
}

/** Базовые акценты видов объектов метаданных (в нижнем регистре ключа). */
export const TYPE_ACCENTS: Readonly<Record<string, string>> = {
	catalog: '#4a8cbf',
	document: '#bf4a4a',
	informationregister: '#4abf6a',
	accumulationregister: '#4abf6a',
	accountingregister: '#6abf4a',
	calculationregister: '#8abf4a',
	enum: '#bfbf4a',
	chartofcharacteristictypes: '#8a4abf',
	chartofaccounts: '#bf4a8a',
	chartofcalculationtypes: '#bf6a4a',
	exchangeplan: '#a070ff',
	filtercriterion: '#bf8a4a',
	functionaloption: '#bf4abf',
	functionaloptionsparameter: '#df9f4a',
	subsystem: '#888888',
	role: '#d98fb0',
	commonattribute: '#6a8abf',
	businessprocess: '#4abfbf',
	task: '#4abfbf',
	constant: '#7a7abf',
	definedtype: '#7a7abf',
	sessionparameter: '#7a7abf',
	sequence: '#bf9a4a',
	documentjournal: '#bf9a4a',
	report: '#c0703a',
	dataprocessor: '#c08040',
	eventsubscription: '#30b0a0',
	scheduledjob: '#30b070',
	commoncommand: '#5050c0',
};

export interface ErEdgeAccentSpec {
	readonly accent: string;
	readonly lineStyle: 'solid' | 'dashed' | 'dotted';
	readonly width: number;
	readonly arrowShape: 'triangle' | 'tee' | 'circle';
}

/** Метаданные акцентов и начертания по видам связей. */
export const EDGE_ACCENTS: Readonly<Record<string, ErEdgeAccentSpec>> = {
	typeComposite: { accent: '#4a8cbf', lineStyle: 'solid', width: 2, arrowShape: 'triangle' },
	registerDimensionType: { accent: '#4a8cbf', lineStyle: 'solid', width: 2, arrowShape: 'triangle' },
	registerResourceType: { accent: '#4a8cbf', lineStyle: 'solid', width: 2, arrowShape: 'triangle' },
	catalogOwners: { accent: '#bf4a4a', lineStyle: 'solid', width: 1.5, arrowShape: 'tee' },
	documentPostingRegisters: { accent: '#4abf6a', lineStyle: 'solid', width: 1.5, arrowShape: 'circle' },
	documentBasedOn: { accent: '#bf6060', lineStyle: 'dashed', width: 1.5, arrowShape: 'triangle' },
	documentJournalEntries: { accent: '#bf9a4a', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	sequenceDocuments: { accent: '#bf8040', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	sequenceRegisters: { accent: '#bf8040', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	filterCriterionType: { accent: '#8a9a40', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	filterCriterionContent: { accent: '#8a9a40', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	commandParameterType: { accent: '#5070bf', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	subscriptionSource: { accent: '#30a0a0', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	subscriptionHandler: { accent: '#30a0a0', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	scheduledJobHandler: { accent: '#30b070', lineStyle: 'dashed', width: 1.5, arrowShape: 'triangle' },
	registerChartOfAccounts: { accent: '#b07040', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	registerChartOfCalculationTypes: { accent: '#b07040', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	chartOfAccountsExtDimensions: { accent: '#8060bf', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	characteristicExtValues: { accent: '#8060bf', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	roleObjectRights: { accent: '#d98fb0', lineStyle: 'dotted', width: 1, arrowShape: 'triangle' },
	functionalOptionLocation: { accent: '#a36ec5', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	functionalOptionAffected: { accent: '#a36ec5', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	fopUseBinding: { accent: '#a36ec5', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	commonAttributeUsage: { accent: '#6a8abf', lineStyle: 'dashed', width: 1.5, arrowShape: 'triangle' },
	exchangePlanContent: { accent: '#a070ff', lineStyle: 'solid', width: 1.5, arrowShape: 'triangle' },
	subsystemMembership: { accent: '', lineStyle: 'dashed', width: 1, arrowShape: 'triangle' },
	subsystemNesting: { accent: '', lineStyle: 'dashed', width: 1, arrowShape: 'triangle' },
};

/** Предвычисленные цвета ребра в текущей теме (без CSS-переменных). */
export interface ErEdgeColors {
	readonly line: string;
	readonly lineStyle: 'solid' | 'dashed' | 'dotted';
	readonly width: number;
	readonly arrowShape: 'triangle' | 'tee' | 'circle';
}

/** Предвычисленная палитра ER-диаграммы для `<canvas>` и SVG без `var(...)`. */
export interface ErThemePalette {
	readonly kind: ThemeKind;
	readonly highContrast: boolean;
	readonly background: string;
	readonly foreground: string;
	readonly muted: string;
	readonly neutralLine: string;
	readonly seedBorder: string;
	readonly selectedBorder: string;
	readonly fontFamily: string;
	readonly defaultNode: NodeColors;
	readonly nodeByType: Readonly<Record<string, NodeColors>>;
	readonly edgeByKind: Readonly<Record<string, ErEdgeColors>>;
}

/** Строит полную WCAG-проверенную палитру узлов и связей без CSS-переменных. */
export function buildErThemePalette(theme: ErTheme): ErThemePalette {
	const highContrast = isHighContrast(theme);
	const neutralLineRgb = lineColor(mix(theme.foreground, theme.background, 0.45), theme);
	const neutralLine = toCss(neutralLineRgb);
	const defaultNode = nodeColors(toCss(theme.muted), theme);

	const nodeByType: Record<string, NodeColors> = {};
	for (const [typeKey, accent] of Object.entries(TYPE_ACCENTS)) {
		nodeByType[typeKey] = nodeColors(accent, theme);
	}

	const edgeByKind: Record<string, ErEdgeColors> = {};
	for (const [kindKey, spec] of Object.entries(EDGE_ACCENTS)) {
		const line = spec.accent ? toCss(accentColor(spec.accent, theme)) : neutralLine;
		edgeByKind[kindKey] = {
			line,
			lineStyle: spec.lineStyle,
			width: spec.width,
			arrowShape: spec.arrowShape,
		};
	}

	return {
		kind: theme.kind,
		highContrast,
		background: toCss(theme.background),
		foreground: toCss(theme.foreground),
		muted: toCss(theme.muted),
		neutralLine,
		seedBorder: toCss(lineColor(theme.seed, theme)),
		selectedBorder: toCss(lineColor(theme.selected, theme)),
		fontFamily: theme.fontFamily,
		defaultNode,
		nodeByType,
		edgeByKind,
	};
}

// ── Контракт сообщений Host ↔ Webview (`erStudioPanel.ts`) ──────────────────

export interface ErThemeUiState {
	readonly visualStyle?: string;
	readonly accentTheme?: string;
	readonly colorThemeKind?: string;
}

export interface ErInitPayload {
	readonly subgraph: ErSubgraph;
	readonly layout?: ErLayoutResult;
	readonly scope: ErScope;
	readonly truncated: boolean;
	readonly fullNodeCount: number;
	readonly availableObjectTypes: readonly string[];
	readonly availableRelationKinds: readonly string[];
	readonly catalog: readonly ErCatalogEntry[];
	readonly availableFormats: readonly ErExportFormat[];
	readonly defaultFormat: ErExportFormat;
	readonly defaultExportDirRel: string;
	readonly objectTypeLabels?: Readonly<Record<string, string>>;
	readonly relationLabels?: Readonly<Record<string, string>>;
	readonly relationGroups?: readonly RelationGroup[];
	readonly typeAccents?: Readonly<Record<string, string>>;
	readonly edgeAccents?: Readonly<Record<string, ErEdgeAccentSpec>>;
}

export interface ErGraphPayload {
	readonly subgraph: ErSubgraph;
	readonly layout?: ErLayoutResult;
	readonly scope: ErScope;
	readonly truncated: boolean;
	readonly fullNodeCount: number;
	readonly availableObjectTypes: readonly string[];
	readonly availableRelationKinds: readonly string[];
	readonly catalog: readonly ErCatalogEntry[];
}

export interface ErSetSubgraphPayload {
	readonly subgraph: ErSubgraph;
	readonly layout?: ErLayoutResult;
	readonly scope: ErScope;
	readonly truncated: boolean;
	readonly fullNodeCount: number;
}

export interface ErInitMessage {
	readonly type: 'init';
	readonly payload: ErInitPayload;
}

export interface ErSetSubgraphMessage {
	readonly type: 'setSubgraph';
	readonly payload: ErSetSubgraphPayload;
}

export interface ErLoadingMessage {
	readonly type: 'loading';
	readonly payload: { readonly message: string };
}

export interface ErGraphReadyMessage {
	readonly type: 'graphReady';
	readonly payload: ErGraphPayload;
}

export interface ErLoadErrorMessage {
	readonly type: 'loadError';
	readonly payload: { readonly message: string };
}

export interface ErThemeChangedMessage {
	readonly type: 'agyThemeChanged';
	readonly uiTheme: ErThemeUiState;
}

export type HostToWebviewMessage =
	| ErInitMessage
	| ErSetSubgraphMessage
	| ErLoadingMessage
	| ErGraphReadyMessage
	| ErLoadErrorMessage
	| ErThemeChangedMessage;

export interface ErReadyMessage {
	readonly type: 'ready';
}

export interface ErOpenObjectMessage {
	readonly type: 'openObject';
	readonly payload: { readonly key: string; readonly sourceId: string; readonly relativePath: string };
}

export interface ErExportContentMessage {
	readonly type: 'exportContent';
	readonly payload: {
		readonly format: ErExportFormat;
		readonly fileExtension: string;
		readonly scopeLabel: string;
		readonly content: string;
		readonly base64: boolean;
	};
}

export interface ErRequestExportMessage {
	readonly type: 'requestExport';
	readonly payload: { readonly format: ErExportFormat };
}

export interface ErLogMessage {
	readonly type: 'log';
	readonly payload: { readonly level: 'info' | 'warn' | 'error'; readonly message: string };
}

export interface ErRequestScopeMessage {
	readonly type: 'requestScope';
	readonly payload: { readonly scope: ErScope };
}

export interface ErRelayoutMessage {
	readonly type: 'relayout';
	readonly payload: {
		readonly direction?: 'LR' | 'TB';
		readonly labelOptions?: ErNodeLabelOptions;
	};
}

export interface ErPickAndAddObjectMessage {
	readonly type: 'pickAndAddObject';
}

export type WebviewToHostMessage =
	| ErReadyMessage
	| ErOpenObjectMessage
	| ErExportContentMessage
	| ErRequestExportMessage
	| ErLogMessage
	| ErRequestScopeMessage
	| ErRelayoutMessage
	| ErPickAndAddObjectMessage;
