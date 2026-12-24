/**
 * Clean-room спецификация мутаций подчинённых узлов метаданных 1C:EDT (`0 sync_fs`).
 *
 * @module edtChildMutationSpec
 */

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

export type ChildMutationMode = 'add' | 'rename' | 'delete' | 'duplicate';

interface ChildSpec {
	readonly opId: string;
	readonly supportsDuplicate: boolean;
	readonly supportsType: boolean;
	readonly nestedInTabularSection?: boolean;
	readonly addPromptTitle: string;
	readonly formatAddedMessage: (name: string) => string;
}

const CHILD_SPECS: Readonly<Record<MutatableChildKind, ChildSpec>> = {
	attribute: {
		opId: 'cf-md-attribute',
		supportsDuplicate: true,
		supportsType: true,
		addPromptTitle: 'Новый реквизит',
		formatAddedMessage: (name) => `Реквизит «${name}» добавлен.`,
	},
	tabularSection: {
		opId: 'cf-md-tabular-section',
		supportsDuplicate: true,
		supportsType: false,
		addPromptTitle: 'Новая табличная часть',
		formatAddedMessage: (name) => `Табличная часть «${name}» добавлена.`,
	},
	tabularAttribute: {
		opId: 'cf-md-tabular-attribute',
		supportsDuplicate: true,
		supportsType: true,
		nestedInTabularSection: true,
		addPromptTitle: 'Новый реквизит табличной части',
		formatAddedMessage: (name) => `Реквизит «${name}» добавлен в табличную часть.`,
	},
	dimension: {
		opId: 'cf-md-dimension',
		supportsDuplicate: true,
		supportsType: true,
		addPromptTitle: 'Новое измерение',
		formatAddedMessage: (name) => `Измерение «${name}» добавлено.`,
	},
	resource: {
		opId: 'cf-md-resource',
		supportsDuplicate: true,
		supportsType: true,
		addPromptTitle: 'Новый ресурс',
		formatAddedMessage: (name) => `Ресурс «${name}» добавлен.`,
	},
	value: {
		opId: 'cf-md-enum-value',
		supportsDuplicate: true,
		supportsType: false,
		addPromptTitle: 'Новое значение перечисления',
		formatAddedMessage: (name) => `Значение «${name}» добавлено.`,
	},
	command: {
		opId: 'cf-md-command',
		supportsDuplicate: false,
		supportsType: false,
		addPromptTitle: 'Новая команда',
		formatAddedMessage: (name) => `Команда «${name}» добавлена.`,
	},
	template: {
		opId: 'cf-md-template',
		supportsDuplicate: false,
		supportsType: false,
		addPromptTitle: 'Новый макет',
		formatAddedMessage: (name) => `Макет «${name}» добавлен.`,
	},
	accountingFlag: {
		opId: 'cf-md-accounting-flag',
		supportsDuplicate: false,
		supportsType: true,
		addPromptTitle: 'Новый признак учёта',
		formatAddedMessage: (name) => `Признак учёта «${name}» добавлен`,
	},
	extDimensionAccountingFlag: {
		opId: 'cf-md-ext-dimension-accounting-flag',
		supportsDuplicate: false,
		supportsType: true,
		addPromptTitle: 'Новый признак учёта субконто',
		formatAddedMessage: (name) => `Признак учёта субконто «${name}» добавлен`,
	},
};

const SECTION_TO_CHILD_KIND: Readonly<Record<string, MutatableChildKind>> = {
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

export function childKindIsMutatable(kind: string): kind is MutatableChildKind {
	return Object.hasOwn(CHILD_SPECS, kind);
}

export function childKindSupportsDuplicate(kind: string): boolean {
	return childKindIsMutatable(kind) && CHILD_SPECS[kind].supportsDuplicate;
}

export function childKindHasType(kind: string): boolean {
	return childKindIsMutatable(kind) && CHILD_SPECS[kind].supportsType;
}

export function childKindOfSection(sectionKind: string): MutatableChildKind | undefined {
	return SECTION_TO_CHILD_KIND[sectionKind];
}

export function childKindTitle(kind: MutatableChildKind): string {
	return CHILD_SPECS[kind].addPromptTitle;
}

export function childKindAddedMessage(kind: MutatableChildKind, name: string): string {
	return CHILD_SPECS[kind].formatAddedMessage(name);
}

export function childMutationOp(kind: MutatableChildKind, mode: ChildMutationMode): string {
	return `${CHILD_SPECS[kind].opId}-${mode}`;
}

export function childKindNeedsTabularSection(kind: MutatableChildKind): boolean {
	return CHILD_SPECS[kind].nestedInTabularSection === true;
}

export function childSupportElementKey(
	kind: string,
	name: string,
	tabularSection?: string
): string | undefined {
	if (!childKindIsMutatable(kind) || kind === 'template') {
		return undefined;
	}
	const spec = CHILD_SPECS[kind];
	const elementPath = spec.nestedInTabularSection && tabularSection ? `${tabularSection}/${name}` : name;
	return `element:${spec.opId}:${elementPath}`;
}
