/**
 * Что можно делать с узлом состава объекта метаданных.
 *
 * Одна таблица на всё: по ней дерево выдаёт узлу токены возможностей, меню
 * показывает пункты, а обработчик выполняет нативную мутацию `.mdo`.
 *
 * @module metadataChildMutations
 */

/** Вид узла состава, у которого есть операции. */
export type MutatableChildKind =
	| 'accountingFlag'
	| 'extDimensionAccountingFlag'
	| 'attribute'
	| 'tabularSection'
	| 'tabularAttribute'
	| 'dimension'
	| 'resource'
	| 'value'
	| 'command'
	| 'template';

interface ChildMutationSpec {
	/** Базовый идентификатор вида операции и ключа поддержки элемента. */
	readonly op: string;
	/** Вид узла поддерживает дублирование. */
	readonly duplicate: boolean;
	/** Операция требует имени табличной части, в которой лежит узел. */
	readonly insideTabularSection?: boolean;
	/** У узла есть тип значения: у табличной части, значения перечисления и команды его нет. */
	readonly typed: boolean;
}

/**
 * Виды узлов и их операции.
 */
const SPEC_BY_KIND: Readonly<Record<MutatableChildKind, ChildMutationSpec>> = {
	attribute: { op: 'cf-md-attribute', duplicate: true, typed: true },
	tabularSection: { op: 'cf-md-tabular-section', duplicate: true, typed: false },
	tabularAttribute: { op: 'cf-md-tabular-attribute', duplicate: true, insideTabularSection: true, typed: true },
	dimension: { op: 'cf-md-dimension', duplicate: true, typed: true },
	resource: { op: 'cf-md-resource', duplicate: true, typed: true },
	value: { op: 'cf-md-enum-value', duplicate: true, typed: false },
	command: { op: 'cf-md-command', duplicate: false, typed: false },
	template: { op: 'cf-md-template', duplicate: false, typed: false },
	accountingFlag: { op: 'cf-md-accounting-flag', duplicate: false, typed: true },
	extDimensionAccountingFlag: { op: 'cf-md-ext-dimension-accounting-flag', duplicate: false, typed: true },
};

/** Раздел объекта, в который добавляют узел: вид раздела -> вид его узлов. */
const CHILD_KIND_BY_SECTION: Readonly<Record<string, MutatableChildKind>> = {
	attributes: 'attribute',
	tabularSections: 'tabularSection',
	dimensions: 'dimension',
	resources: 'resource',
	values: 'value',
	commands: 'command',
	templates: 'template',
	accountingFlags: 'accountingFlag',
	extDimensionAccountingFlags: 'extDimensionAccountingFlag',
};

/** Узел этого вида умеет переименовываться и удаляться. */
export function childKindIsMutatable(kind: string): kind is MutatableChildKind {
	return kind in SPEC_BY_KIND;
}

/** Узел этого вида умеет дублироваться. */
export function childKindSupportsDuplicate(kind: string): boolean {
	return childKindIsMutatable(kind) && SPEC_BY_KIND[kind].duplicate;
}

/** У узла этого вида есть тип значения, который можно сменить. */
export function childKindHasType(kind: string): boolean {
	return childKindIsMutatable(kind) && SPEC_BY_KIND[kind].typed;
}


/** Вид узлов раздела: в этот раздел можно добавлять, если он известен. */
export function childKindOfSection(sectionKind: string): MutatableChildKind | undefined {
	return CHILD_KIND_BY_SECTION[sectionKind];
}

/** Название нового узла для заголовка окна ввода имени. */
export function childKindTitle(kind: MutatableChildKind): string {
	const titles: Record<MutatableChildKind, string> = {
		attribute: 'Новый реквизит',
		tabularSection: 'Новая табличная часть',
		tabularAttribute: 'Новый реквизит табличной части',
		dimension: 'Новое измерение',
		resource: 'Новый ресурс',
		value: 'Новое значение перечисления',
		command: 'Новая команда',
		template: 'Новый макет',
		accountingFlag: 'Новый признак учёта',
		extDimensionAccountingFlag: 'Новый признак учёта субконто',
	};
	return titles[kind];
}

/** Сообщение об успехе после добавления узла. */
export function childKindAddedMessage(kind: MutatableChildKind, name: string): string {
	const messages: Record<MutatableChildKind, string> = {
		attribute: `Реквизит «${name}» добавлен.`,
		tabularSection: `Табличная часть «${name}» добавлена.`,
		tabularAttribute: `Реквизит «${name}» добавлен в табличную часть.`,
		dimension: `Измерение «${name}» добавлено.`,
		resource: `Ресурс «${name}» добавлен.`,
		value: `Значение «${name}» добавлено.`,
		command: `Команда «${name}» добавлена.`,
		template: `Макет «${name}» добавлен.`,
		accountingFlag: `Признак учёта «${name}» добавлен`,
		extDimensionAccountingFlag: `Признак учёта субконто «${name}» добавлен`,
	};
	return messages[kind];
}

/** Режим операции над узлом состава. */
export type ChildMutationMode = 'add' | 'rename' | 'delete' | 'duplicate';

/** Идентификатор операции для вида узла и режима. */
export function childMutationOp(kind: MutatableChildKind, mode: ChildMutationMode): string {
	return `${SPEC_BY_KIND[kind].op}-${mode}`;
}

/** Операции вида требуют имени табличной части. */
export function childKindNeedsTabularSection(kind: MutatableChildKind): boolean {
	return SPEC_BY_KIND[kind].insideTabularSection === true;
}

/**
 * Ключ правила поддержки узла состава: правило поставки заведено на каждый
 * элемент объекта, а не только на его файл.
 *
 * @param tabularSection Имя табличной части для узла внутри неё.
 */
export function childSupportElementKey(
	kind: string,
	name: string,
	tabularSection?: string
): string | undefined {
	if (!childKindIsMutatable(kind) || kind === 'template') {
		return undefined;
	}
	const spec = SPEC_BY_KIND[kind];
	const path = spec.insideTabularSection && tabularSection ? `${tabularSection}/${name}` : name;
	return `element:${spec.op}:${path}`;
}
