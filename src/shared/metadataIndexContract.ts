/**
 * Pure Node контракты 3-уровневого индекса метаданных (`.agt/metadata-index/v1/`).
 *
 * Модуль не зависит от `vscode` и может использоваться в Worker Threads, Node-тестах
 * и сторонних адаптерах хранилища через `IMetadataIndexStore` / `IMetadataIndexReader`.
 *
 * @module metadataIndexContract
 */

import type { EdtSupportRulesModel } from '../features/metadata/edtSupportRules';

export const METADATA_INDEX_FORMAT_VERSION = 1 as const;

export interface ObjectStructureAttrSummary {
	readonly name: string;
	readonly synonym?: string;
	readonly type?: string;
}

export interface ObjectStructureTabularSummary {
	readonly name: string;
	readonly synonym?: string;
	readonly attributes: readonly ObjectStructureAttrSummary[];
	readonly standardAttributeSynonyms?: Readonly<Record<string, string>>;
}

export interface CommonModuleSummary {
	readonly global: boolean;
	readonly server: boolean;
	readonly serverCall: boolean;
	readonly clientManagedApplication: boolean;
	readonly clientOrdinaryApplication: boolean;
	readonly externalConnection: boolean;
	readonly privileged: boolean;
	readonly returnValuesReuse: string;
}

export interface EventSubscriptionSummary {
	readonly source?: readonly string[];
	readonly event?: string;
	readonly handler?: string;
}

export interface ScheduledJobSummary {
	readonly methodName?: string;
	readonly use?: boolean;
	readonly predefined?: boolean;
	readonly key?: string;
}

export interface FunctionalOptionSummary {
	readonly location?: string;
	readonly privilegedGetMode?: boolean;
	readonly content?: readonly string[];
}

export interface CommonAttributeSummary {
	readonly type?: readonly string[];
	readonly autoUse?: string;
	readonly content?: ReadonlyArray<{ readonly mdObject: string; readonly use: string }>;
}

export interface HttpServiceUrlTemplateSummary {
	readonly name: string;
	readonly template?: string;
	readonly methods?: ReadonlyArray<{
		readonly name: string;
		readonly httpMethod?: string;
		readonly handler?: string;
	}>;
}

export interface HttpServiceSummary {
	readonly rootURL?: string;
	readonly urlTemplates?: readonly HttpServiceUrlTemplateSummary[];
}

export interface ObjectStructureSummary {
	readonly kind: string;
	readonly internalName: string;
	readonly synonym?: string;
	readonly uuid?: string;
	readonly objectBelonging?: string;
	readonly mdoRelPath?: string;
	readonly mtimeMs?: number;
	readonly size?: number;
	readonly attributes: readonly ObjectStructureAttrSummary[];
	readonly tabularSections: readonly ObjectStructureTabularSummary[];
	readonly forms: readonly string[];
	readonly templates: readonly string[];
	readonly commands: readonly string[];
	readonly dimensions?: readonly string[];
	readonly resources?: readonly string[];
	readonly enumValues?: readonly string[];
	readonly recalculations?: readonly string[];
	readonly addressingAttributes?: readonly string[];
	readonly columns?: readonly string[];
	readonly accountingFlags?: readonly string[];
	readonly extDimensionAccountingFlags?: readonly string[];
	readonly operations?: readonly string[];
	readonly urlTemplates?: readonly string[];
	readonly channels?: readonly string[];
	readonly tables?: readonly string[];
	readonly cubes?: readonly string[];
	readonly functions?: readonly string[];
	readonly standardAttributes?: readonly string[];
	readonly standardAttributeSynonyms?: Readonly<Record<string, string>>;
	readonly childSynonyms?: Readonly<Record<string, string>>;
	readonly commandSynonyms?: Readonly<Record<string, string>>;
	// Поля метаданных для BSL (R1):
	readonly commonModule?: CommonModuleSummary;
	readonly definedTypes?: readonly string[];
	readonly registerRecords?: readonly string[];
	readonly eventSubscription?: EventSubscriptionSummary;
	readonly scheduledJob?: ScheduledJobSummary;
	readonly functionalOption?: FunctionalOptionSummary;
	readonly commonAttribute?: CommonAttributeSummary;
	readonly httpService?: HttpServiceSummary;
}

export interface CompactCatalogItem {
	readonly objectType: string;
	readonly name: string;
	readonly relativePath: string;
	readonly uuid?: string;
	readonly synonym?: string;
	readonly objectBelonging?: string;
	readonly support?: string;
	readonly templateKind?: string;
	readonly moduleRelPath?: string;
	readonly formRelPath?: string;
	readonly mtimeMs?: number;
	readonly size?: number;
}

export interface CompactCatalogSource {
	readonly kind: string;
	readonly id: string;
	readonly label: string;
	readonly configurationXmlRelativePath: string;
	readonly metadataRootRelativePath: string;
	readonly schemaVersion?: string;
	readonly compatMode?: string;
	readonly version?: string;
	readonly schemaSupported?: boolean;
	readonly support?: string;
	readonly supportEditingEnabled?: boolean;
	readonly supportGeneration?: string;
	readonly itemsByType: Readonly<Record<string, readonly CompactCatalogItem[]>>;
}

export interface CompactCatalogSnapshot {
	readonly version: typeof METADATA_INDEX_FORMAT_VERSION;
	readonly projectRoot: string;
	readonly mainSchemaVersion: string;
	readonly mainSchemaVersionFlag: string;
	readonly generatedAt: number;
	readonly sources: readonly CompactCatalogSource[];
}

export interface CommandsIndexEntry {
	readonly command: string;
	readonly name: string;
	readonly title: string;
	readonly sourceKind: 'CommonCommand' | 'ObjectCommand';
	readonly ownerObject?: string;
	readonly ownerTitle?: string;
	readonly defaultGroup?: string;
	readonly group: string;
	readonly representation: string;
	readonly toolTip: string;
	readonly suggestedSection: 'navigationPanel' | 'commandBar';
	readonly parameterTypes: readonly string[];
}

export interface CommandsIndexGroup {
	readonly id: string;
	readonly title: string;
	readonly section: 'navigationPanel' | 'commandBar';
}

export interface CommandsIndexSubsystem {
	readonly name: string;
	readonly title: string;
	readonly desktop: boolean;
	readonly content: readonly string[];
}

export interface CommandsIndexSnapshot {
	readonly version: typeof METADATA_INDEX_FORMAT_VERSION;
	readonly sourceId: string;
	readonly generatedAt: number;
	readonly commands: readonly CommandsIndexEntry[];
	readonly objectTitles: Readonly<Record<string, string>>;
	readonly customGroups: readonly CommandsIndexGroup[];
	readonly subsystems: readonly CommandsIndexSubsystem[];
}

export interface MetadataIndexSourceManifestEntry {
	readonly id: string;
	readonly kind: string;
	readonly configMdoRelPath: string;
	readonly configMdoMtimeMs: number;
	readonly configMdoSize: number;
	readonly distrRelPath?: string;
	readonly distrMtimeMs?: number;
	readonly distrSize?: number;
	readonly distrGenerationId?: string;
	readonly objectCount: number;
	readonly gitHead?: string;
	readonly commandsInvalidatedAt?: number;
	readonly shardKinds: readonly string[];
}

export interface MetadataIndexManifest {
	readonly formatVersion: typeof METADATA_INDEX_FORMAT_VERSION;
	readonly projectRoot: string;
	readonly updatedAt: number;
	readonly sources: readonly MetadataIndexSourceManifestEntry[];
}

export interface MetadataIndexDeltaEvent {
	readonly projectRoot: string;
	readonly sourceId?: string;
	readonly kind: 'delta' | 'full' | 'invalidated';
	readonly changedPaths: readonly string[];
	readonly timestamp: number;
}

export interface IMetadataIndexReader {
	readManifest(): Promise<MetadataIndexManifest | undefined>;
	readCatalog(sourceId: string): Promise<CompactCatalogSource | undefined>;
	readSupportRules(sourceId: string): Promise<EdtSupportRulesModel | undefined>;
	readCommands(sourceId: string): Promise<CommandsIndexSnapshot | undefined>;
	readShard(sourceId: string, kind: string): Promise<Readonly<Record<string, ObjectStructureSummary>> | undefined>;
}

export interface IMetadataIndexStore extends IMetadataIndexReader {
	writeManifest(manifest: MetadataIndexManifest): Promise<void>;
	writeCatalog(sourceId: string, catalog: CompactCatalogSource): Promise<void>;
	writeSupportRules(sourceId: string, model: EdtSupportRulesModel): Promise<void>;
	writeCommands(sourceId: string, commands: CommandsIndexSnapshot): Promise<void>;
	writeShard(sourceId: string, kind: string, entries: Readonly<Record<string, ObjectStructureSummary>>): Promise<void>;
	clear(): Promise<void>;
}
