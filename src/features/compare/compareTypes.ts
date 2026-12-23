/**
 * Типы и контракты потокового движка 2-way / 3-way сравнения и объединения 1C:EDT.
 *
 * Чистый Node-модуль без импорта `vscode`.
 *
 * @module compareTypes
 */

import type { SharedCompareSourceKind } from '../../shared/compareCommandContract';
import type { EdtSupportRulesModel } from '../metadata/edtSupportRules';

/** Поддерживаемые виды источников сравнения (соответствуют `compareCommandContract.ts`). */
export type CompareSourceKind = SharedCompareSourceKind;

/** Режим сравнения: 2-стороннее или 3-стороннее (с общим предком). */
export type CompareMode = 'twoWay' | 'threeWay';

/** Стратегия сопоставления объектов и дочерних элементов. */
export type MatchingStrategy = 'UUID' | 'NAME' | 'UUID_THEN_NAME';

/** Правило объединения для узла, секции или свойства. */
export type MergeRule =
	| 'TAKE_MAIN'
	| 'TAKE_OTHER'
	| 'MERGE'
	| 'MERGE_PREFER_MAIN'
	| 'MERGE_PREFER_OTHER'
	| 'CUSTOM_MERGE'
	| 'SKIP'
	| 'UNDECIDED';

/** Фильтры дерева сравнения (включая пресеты обновления ERP/КА). */
export type ComparisonFilterKind =
	| 'ALL'
	| 'DIFFS_ONLY'
	| 'TWICE_CHANGED'
	| 'CONFLICTING_CHANGES'
	| 'TWICE_CHANGED_SAME'
	| 'ONLY_OTHER_CHANGED'
	| 'ONLY_MAIN_CHANGED'
	| 'ONLY_MAIN'
	| 'ONLY_OTHER'
	| 'ADDED_IN_OTHER'
	| 'DELETED_IN_OTHER'
	| 'SUPPORTED_CHANGED'
	| 'ORDER_CHANGED'
	| 'BSL_ONLY'
	| 'METADATA_ONLY';

/** Состояние поддержки объекта по `Configuration.distr`. */
export type SupportState = 'locked' | 'editable' | 'custom';

/** Статус сравнения объекта. */
export type CompareNodeStatus =
	| 'IDENTICAL'
	| 'MODIFIED'
	| 'ONLY_MAIN'
	| 'ONLY_OTHER'
	| 'ADDED_IN_OTHER'
	| 'DELETED_IN_OTHER'
	| 'CONFLICT';

/** Входное описание источника для сравнения. */
export interface CompareSourceSpec {
	readonly kind: CompareSourceKind;
	readonly target: string;
	readonly label?: string;
	readonly gitRef?: string;
	readonly subPath?: string;
	readonly ibUser?: string;
	readonly ibPassword?: string;
	readonly extensionName?: string;
	readonly platformPath?: string;
	readonly edtPath?: string;
	readonly timeoutMs?: number;
}

/** Нормализованный источник сравнения, приведённый к каталогу EDT `src/`. */
export interface ResolvedCompareSource {
	readonly kind: CompareSourceKind;
	readonly originalTarget: string;
	readonly label: string;
	readonly projectRoot: string;
	readonly srcDir: string;
	readonly isTemp: boolean;
	readonly tempDir?: string;
	readonly worktreeRepoDir?: string;
	readonly formatDetected: 'edt' | 'designerXml' | 'infobase' | 'configFile' | 'gitRef';
	dispose(): Promise<void>;
}

/** Файл внутри каталога объекта EDT, проиндексированный воркером. */
export interface IndexedObjectFile {
	readonly relPath: string;
	readonly sha1: string;
	readonly size: number;
}

/** Индексная запись одного объекта метаданных EDT. */
export interface IndexedObjectEntry {
	readonly id: string;
	readonly mdType: string;
	readonly name: string;
	readonly uuid: string;
	readonly synonym?: string;
	readonly mdoRelPath: string;
	readonly dirRelPath: string;
	readonly aggregateHash: string;
	readonly files: readonly IndexedObjectFile[];
	readonly subsystemIds: readonly string[];
}

/** Описатель подсистемы в проиндексированном источнике. */
export interface IndexedSubsystemInfo {
	readonly id: string;
	readonly name: string;
	readonly title: string;
	readonly content: readonly string[];
}

/** Полный снимок проиндексированного источника EDT `src/`. */
export interface IndexedSourceSnapshot {
	readonly label: string;
	readonly srcDir: string;
	readonly objects: readonly IndexedObjectEntry[];
	readonly byId: ReadonlyMap<string, IndexedObjectEntry>;
	readonly byUuid: ReadonlyMap<string, IndexedObjectEntry>;
	readonly subsystems: readonly IndexedSubsystemInfo[];
	readonly subsystemIdsByObject: ReadonlyMap<string, readonly string[]>;
	readonly supportRules?: EdtSupportRulesModel;
	readonly stats: {
		readonly totalObjects: number;
		readonly durationMs: number;
		readonly usedWorkers: boolean;
	};
}

/** Информация о прогрессе индексации и сравнения. */
export interface CompareProgressInfo {
	readonly phase: 'resolving' | 'indexing' | 'matching' | 'expanding';
	readonly message: string;
	readonly completed?: number;
	readonly total?: number;
}

/** Настройки сессии сравнения. */
export interface CompareOptions {
	readonly mode: CompareMode;
	readonly matchingStrategy: MatchingStrategy;
	readonly allowDeleteMainObjects?: boolean;
	readonly compareBslWithStructure?: boolean;
	readonly readOnly?: boolean;
	readonly useWorkers?: boolean;
	readonly preset?: 'default' | 'erpUpgrade3Way';
	readonly signal?: AbortSignal;
	readonly onProgress?: (info: CompareProgressInfo) => void;
}

/** Дифф одного свойства `.mdo`. */
export interface MdoPropertyDiffEntry {
	readonly key: string;
	readonly label: string;
	readonly mainValue?: string;
	readonly otherValue?: string;
	readonly ancestorValue?: string;
	readonly changed: boolean;
	readonly twiceChanged: boolean;
	readonly conflicting: boolean;
	mergeRule: MergeRule;
}

/** Дифф элемента дочерней коллекции `.mdo` (реквизит, ТЧ, форма, макет, команда и др.). */
export interface MdoChildItemDiff {
	readonly id: string;
	readonly name: string;
	readonly uuidMain?: string;
	readonly uuidOther?: string;
	readonly uuidAncestor?: string;
	readonly status: CompareNodeStatus;
	readonly twiceChanged: boolean;
	readonly conflicting: boolean;
	readonly orderChanged: boolean;
	readonly properties: readonly MdoPropertyDiffEntry[];
	mergeRule: MergeRule;
}

/** Дифф дочерней коллекции `.mdo`. */
export interface MdoChildCollectionDiff {
	readonly collectionKey: string;
	readonly label: string;
	readonly orderChanged: boolean;
	readonly items: readonly MdoChildItemDiff[];
}

/** Строка табличного диффа прав роли (`Rights.rights`). */
export interface RightsTabularDiffRow {
	readonly id: string;
	readonly objectName: string;
	readonly rightName: string;
	readonly mainValue?: boolean;
	readonly otherValue?: boolean;
	readonly ancestorValue?: boolean;
	readonly mainRls?: string;
	readonly otherRls?: string;
	readonly ancestorRls?: string;
	readonly status: CompareNodeStatus;
	readonly twiceChanged: boolean;
	readonly conflicting: boolean;
	mergeRule: MergeRule;
}

/** Табличный дифф документа прав роли `Rights.rights`. */
export interface RightsTabularDiff {
	readonly flags: readonly MdoPropertyDiffEntry[];
	readonly rows: readonly RightsTabularDiffRow[];
	readonly templates: readonly MdoPropertyDiffEntry[];
	readonly hasChanges: boolean;
}

/** Строка табличного диффа предопределённых элементов (`Predefined.xml` / EDT `<predefined>`). */
export interface PredefinedTabularDiffRow {
	readonly id: string;
	readonly path: string;
	readonly name: string;
	readonly uuidMain?: string;
	readonly uuidOther?: string;
	readonly uuidAncestor?: string;
	readonly descriptionMain?: string;
	readonly descriptionOther?: string;
	readonly descriptionAncestor?: string;
	readonly codeMain?: string;
	readonly codeOther?: string;
	readonly codeAncestor?: string;
	readonly isFolder?: boolean;
	readonly extraMain?: string;
	readonly extraOther?: string;
	readonly extraAncestor?: string;
	readonly status: CompareNodeStatus;
	readonly twiceChanged: boolean;
	readonly conflicting: boolean;
	mergeRule: MergeRule;
}

/** Табличный дифф предопределённых элементов. */
export interface PredefinedTabularDiff {
	readonly rows: readonly PredefinedTabularDiffRow[];
	readonly hasChanges: boolean;
}

/** Тип секции BSL-модуля по Clean-Room модели 1C:EDT. */
export type BslSectionType =
	| 'DECLARATION'
	| 'REGION_PREPROCESSOR'
	| 'IF_PREPROCESSOR'
	| 'PROCEDURE'
	| 'FUNCTION'
	| 'MAIN';

/** Выделенная при однопроходном разборе секция BSL-модуля. */
export interface BslParsedSection {
	readonly type: BslSectionType;
	readonly name: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly text: string;
	readonly lines: readonly string[];
}

/** Внутристрочный токен сравнения (word/char inline diff). */
export interface BslInlineDiffToken {
	readonly kind: 'equal' | 'added' | 'removed';
	readonly text: string;
}

/** Сравнённая пара строк с токенами внутристрочного диффа. */
export interface BslInlineLineDiff {
	readonly lineOffset: number;
	readonly oldTokens: readonly BslInlineDiffToken[];
	readonly newTokens: readonly BslInlineDiffToken[];
}

/** Тип блока различий BSL для 2-way / 3-way Araxis-лент. */
export type BslHunkKind =
	| 'equal'
	| 'modified'
	| 'added'
	| 'deleted'
	| 'mainOnly'
	| 'otherOnly'
	| 'bothSame'
	| 'conflict';

/** Блок различий (hunk) в BSL-модуле. */
export interface BslDiffHunk {
	readonly id: string;
	readonly kind: BslHunkKind;
	readonly sectionId?: string;
	readonly sectionName?: string;
	readonly mainStart: number;
	readonly mainEnd: number;
	readonly otherStart: number;
	readonly otherEnd: number;
	readonly ancestorStart: number;
	readonly ancestorEnd: number;
	readonly resultStart: number;
	readonly resultEnd: number;
	readonly mainLines: readonly string[];
	readonly otherLines: readonly string[];
	readonly ancestorLines: readonly string[];
	readonly resultLines: readonly string[];
	readonly inlineMain?: readonly BslInlineLineDiff[];
	readonly inlineOther?: readonly BslInlineLineDiff[];
}

/** Сравнение одной секции BSL-модуля. */
export interface BslComparedSection {
	readonly id: string;
	readonly type: BslSectionType;
	readonly name: string;
	readonly status: CompareNodeStatus;
	readonly twiceChanged: boolean;
	readonly conflicting: boolean;
	readonly mainStartLine?: number;
	readonly mainEndLine?: number;
	readonly otherStartLine?: number;
	readonly otherEndLine?: number;
	readonly ancestorStartLine?: number;
	readonly ancestorEndLine?: number;
	readonly mainText: string;
	readonly otherText: string;
	readonly ancestorText: string;
	readonly mergedText: string;
	readonly hunks: readonly BslDiffHunk[];
	mergeRule: MergeRule;
}

/** Результат структурного сравнения одного `.bsl`-файла. */
export interface BslStructuralCompareResult {
	readonly identical: boolean;
	readonly mode: CompareMode;
	readonly compareWithStructure: boolean;
	readonly hasConflicts: boolean;
	readonly orderChanged: boolean;
	readonly mainText: string;
	readonly otherText: string;
	readonly ancestorText: string;
	readonly autoMergedText: string;
	readonly sections: readonly BslComparedSection[];
	readonly hunks: readonly BslDiffHunk[];
}

/** Сравнение одного BSL-файла внутри каталога объекта. */
export interface BslFileCompareResult {
	readonly relPath: string;
	readonly status: CompareNodeStatus;
	readonly twiceChanged: boolean;
	readonly conflicting: boolean;
	readonly compare: BslStructuralCompareResult;
}

/** Прочий файл внутри объекта (Form.form, Template.*, Help и т.п.). */
export interface OtherFileDiffEntry {
	readonly relPath: string;
	readonly mainHash?: string;
	readonly otherHash?: string;
	readonly ancestorHash?: string;
	readonly status: CompareNodeStatus;
	readonly twiceChanged: boolean;
	readonly conflicting: boolean;
}

/** Детальный разбор объекта сравнения, загружаемый лениво через `expandNodeDeep`. */
export interface CompareDeepDetail {
	readonly nodeId: string;
	readonly loadedAt: number;
	readonly properties: readonly MdoPropertyDiffEntry[];
	readonly childCollections: readonly MdoChildCollectionDiff[];
	readonly rightsDiff?: RightsTabularDiff;
	readonly predefinedDiff?: PredefinedTabularDiff;
	readonly bslFiles: readonly BslFileCompareResult[];
	readonly otherFilesDiff: readonly OtherFileDiffEntry[];
}

/** Основная DTO-запись объекта в дереве сравнения. */
export interface CompareNodeDto {
	readonly id: string;
	readonly mdType: string;
	readonly name: string;
	readonly otherName?: string;
	readonly ancestorName?: string;
	readonly label: string;
	readonly uuidMain?: string;
	readonly uuidOther?: string;
	readonly uuidAncestor?: string;
	readonly mdoRelPathMain?: string;
	readonly mdoRelPathOther?: string;
	readonly mdoRelPathAncestor?: string;
	readonly dirRelPathMain?: string;
	readonly dirRelPathOther?: string;
	readonly dirRelPathAncestor?: string;
	readonly aggregateHashMain?: string;
	readonly aggregateHashOther?: string;
	readonly aggregateHashAncestor?: string;
	status: CompareNodeStatus;
	twiceChanged: boolean;
	conflicting: boolean;
	twiceChangedSame: boolean;
	mainChanged: boolean;
	otherChanged: boolean;
	orderChanged: boolean;
	hasBslDiff: boolean;
	hasMetadataDiff: boolean;
	supportState: SupportState;
	supportStateOther?: SupportState;
	mergeRule: MergeRule;
	reviewed: boolean;
	subsystemIds: string[];
	customMergedText?: string;
	customMergedFiles?: Record<string, string>;
	matchedBy: 'UUID' | 'NAME' | 'MANUAL' | 'NONE';
	manualPaired: boolean;
	fastSkipped: boolean;
	deepDetail?: CompareDeepDetail;
}

/** Запись ручного соответствия между объектами разных сторон. */
export interface ManualCorrespondenceEntry {
	readonly mainId: string;
	readonly otherId: string;
	readonly ancestorId?: string;
}

/** Сводная статистика сессии сравнения. */
export interface CompareSessionStats {
	readonly total: number;
	readonly identical: number;
	readonly fastSkipped: number;
	readonly modified: number;
	readonly onlyMain: number;
	readonly onlyOther: number;
	readonly addedInOther: number;
	readonly deletedInOther: number;
	readonly twiceChanged: number;
	readonly conflicting: number;
	readonly twiceChangedSame: number;
	readonly reviewed: number;
	readonly durationMs: number;
}

/** Активная сессия 2-way / 3-way сравнения. */
export interface CompareSession {
	readonly id: string;
	readonly createdAt: number;
	readonly mode: CompareMode;
	readonly matchingStrategy: MatchingStrategy;
	readonly options: CompareOptions;
	readonly mainSource: Pick<ResolvedCompareSource, 'kind' | 'originalTarget' | 'label' | 'projectRoot' | 'srcDir' | 'formatDetected'>;
	readonly otherSource: Pick<ResolvedCompareSource, 'kind' | 'originalTarget' | 'label' | 'projectRoot' | 'srcDir' | 'formatDetected'>;
	readonly ancestorSource?: Pick<ResolvedCompareSource, 'kind' | 'originalTarget' | 'label' | 'projectRoot' | 'srcDir' | 'formatDetected'>;
	nodes: CompareNodeDto[];
	nodeById: Map<string, CompareNodeDto>;
	readonly manualCorrespondences: ManualCorrespondenceEntry[];
	readonly brokenCorrespondenceNodeIds: Set<string>;
	readonly subsystems: readonly { readonly id: string; readonly name: string; readonly title: string }[];
	stats: CompareSessionStats;
	filterCounts: Record<ComparisonFilterKind, number>;
	readonly mainSnapshot: IndexedSourceSnapshot;
	readonly otherSnapshot: IndexedSourceSnapshot;
	readonly ancestorSnapshot?: IndexedSourceSnapshot;
}
