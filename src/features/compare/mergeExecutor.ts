/**
 * Атомарный исполнитель объединения 1C:EDT с EXDEV-безопасным откатом,
 * мьютексом от параллельного запуска, проверкой несохранённых файлов
 * и сбросом кэшей метаданных (`.agt/metadata-index/v1/`, `projectLayout`, `edtSupportRules`).
 *
 * Чистый Node-модуль без импорта `vscode`.
 *
 * @module mergeExecutor
 */

import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { invalidateProjectLayout, invalidateProjectLayoutsContaining } from '../../shared/workspace/layoutScanner';
import { AGT_METADATA_INDEX_V1_REL_DIR, PROJECT_STATE_DIR } from '../../shared/projectStateDir';
import { invalidateEdtSupportRulesCache } from '../metadata/edtSupportRules';
import { expandNodeDeep } from './compareEngine';
import type {
	BslComparedSection,
	CompareNodeDto,
	CompareSession,
	MdoChildCollectionDiff,
	MdoPropertyDiffEntry,
	MergeRule,
	PredefinedTabularDiffRow,
	RightsTabularDiffRow,
} from './compareTypes';
import { getAppliedDeepSettings, type SerializedObjectMergeSetting } from './mergeSettingsSerializer';

const MD_TYPE_TO_CONFIG_TAG: Readonly<Record<string, string>> = {
	Subsystem: 'subsystems',
	CommonModule: 'commonModules',
	SessionParameter: 'sessionParameters',
	Role: 'roles',
	CommonAttribute: 'commonAttributes',
	ExchangePlan: 'exchangePlans',
	FilterCriterion: 'filterCriteria',
	EventSubscription: 'eventSubscriptions',
	ScheduledJob: 'scheduledJobs',
	Bot: 'bots',
	FunctionalOption: 'functionalOptions',
	FunctionalOptionsParameter: 'functionalOptionsParameters',
	DefinedType: 'definedTypes',
	SettingsStorage: 'settingsStorages',
	CommonCommand: 'commonCommands',
	CommandGroup: 'commandGroups',
	CommonForm: 'commonForms',
	CommonTemplate: 'commonTemplates',
	CommonPicture: 'commonPictures',
	XDTOPackage: 'xdtoPackages',
	WebService: 'webServices',
	HTTPService: 'httpServices',
	Interface: 'interfaces',
	WSReference: 'wsReferences',
	WebSocketClient: 'webSocketClients',
	IntegrationService: 'integrationServices',
	StyleItem: 'styleItems',
	Style: 'styles',
	Language: 'languages',
	PaletteColor: 'paletteColors',
	Queue: 'queues',
	Constant: 'constants',
	Catalog: 'catalogs',
	Document: 'documents',
	DocumentNumerator: 'documentNumerators',
	Sequence: 'sequences',
	DocumentJournal: 'documentJournals',
	Enum: 'enums',
	Report: 'reports',
	DataProcessor: 'dataProcessors',
	ChartOfCharacteristicTypes: 'chartsOfCharacteristicTypes',
	ChartOfAccounts: 'chartsOfAccounts',
	ChartOfCalculationTypes: 'chartsOfCalculationTypes',
	InformationRegister: 'informationRegisters',
	AccumulationRegister: 'accumulationRegisters',
	AccountingRegister: 'accountingRegisters',
	CalculationRegister: 'calculationRegisters',
	BusinessProcess: 'businessProcesses',
	Task: 'tasks',
	ExternalDataSource: 'externalDataSources',
	ExternalDataProcessor: 'externalDataProcessors',
	ExternalReport: 'externalReports',
};

const activeMergeLocks = new Set<string>();

function normalizeLockKey(targetPath: string): string {
	const resolved = path.resolve(targetPath);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Проверяет, выполняется ли сейчас объединение для указанного каталога EDT `src/`. */
export function isMergeInFlight(mainSrcDir: string): boolean {
	return activeMergeLocks.has(normalizeLockKey(mainSrcDir));
}

export interface ExecuteMergeProgress {
	readonly completed: number;
	readonly total: number;
	readonly nodeId?: string;
	readonly message: string;
}

export interface ExecuteMergeOptions {
	readonly allowMainDelete?: boolean;
	readonly allowLockedEdits?: boolean;
	readonly strictLockedGuard?: boolean;
	readonly failOnUndecided?: boolean;
	readonly updateSupportRules?: boolean;
	readonly allowConflictMarkers?: boolean;
	readonly backupBaseDir?: string;
	readonly checkDirtyFiles?: (absPaths: readonly string[]) => readonly string[] | Promise<readonly string[]>;
	readonly onInvalidateCache?: (projectRoot: string, touchedAbsPaths: readonly string[]) => void | Promise<void>;
	readonly onProgress?: (info: ExecuteMergeProgress) => void;
	readonly onBeforeWriteFile?: (absPath: string, relPath: string) => void | Promise<void>;
}

export interface MergeExecutedItem {
	readonly nodeId: string;
	readonly mdType: string;
	readonly name: string;
	readonly action: 'added' | 'updated' | 'deleted' | 'skipped';
	readonly mergeRule: MergeRule;
	readonly touchedFiles: readonly string[];
}

export interface ExecuteMergeResult {
	readonly sessionId: string;
	readonly targetProjectRoot: string;
	readonly targetSrcDir: string;
	readonly backupDir: string;
	readonly appliedCount: number;
	readonly addedCount: number;
	readonly updatedCount: number;
	readonly deletedCount: number;
	readonly skippedCount: number;
	readonly skippedLockedNodeIds: readonly string[];
	readonly undecidedNodeIds: readonly string[];
	readonly touchedFiles: readonly string[];
	readonly items: readonly MergeExecutedItem[];
	readonly warnings: readonly string[];
	readonly durationMs: number;
}

interface BackedUpFileEntry {
	readonly originalAbs: string;
	readonly backupAbs: string;
}

interface BackedUpDirEntry {
	readonly originalAbs: string;
	readonly backupAbs: string;
}

class AtomicMergeTransaction {
	private readonly createdFiles: string[] = [];
	private readonly createdFileSet = new Set<string>();
	private readonly createdDirs: string[] = [];
	private readonly backedUpFiles = new Map<string, BackedUpFileEntry>();
	private readonly backedUpDirs: BackedUpDirEntry[] = [];
	private readonly touchedSet = new Set<string>();
	private backupSeq = 0;

	constructor(
		private readonly srcDir: string,
		public readonly backupDir: string,
		private readonly onBeforeWriteFile?: (absPath: string, relPath: string) => void | Promise<void>
	) {}

	get touchedFiles(): string[] {
		return [...this.touchedSet];
	}

	async init(): Promise<void> {
		await fs.mkdir(path.join(this.backupDir, 'files'), { recursive: true });
		await fs.mkdir(path.join(this.backupDir, 'deleted'), { recursive: true });
	}

	private async ensureDirTracked(dirPath: string): Promise<void> {
		const resolved = path.resolve(dirPath);
		const missing: string[] = [];
		let cur = resolved;
		while (true) {
			try {
				await fs.access(cur);
				break;
			} catch {
				missing.push(cur);
				const parent = path.dirname(cur);
				if (parent === cur) {
					break;
				}
				cur = parent;
			}
		}
		for (let i = missing.length - 1; i >= 0; i -= 1) {
			await fs.mkdir(missing[i], { recursive: true });
			this.createdDirs.push(missing[i]);
		}
	}

	async backupExistingFile(absPath: string): Promise<boolean> {
		const key = normalizeLockKey(absPath);
		if (this.createdFileSet.has(key) || this.backedUpFiles.has(key)) {
			return true;
		}
		try {
			const st = await fs.stat(absPath);
			if (!st.isFile()) {
				return false;
			}
		} catch {
			return false;
		}
		this.backupSeq += 1;
		const rel = path.relative(this.srcDir, absPath).replace(/[\\/:*?"<>|]/g, '_');
		const backupAbs = path.join(this.backupDir, 'files', `${String(this.backupSeq).padStart(5, '0')}_${rel}`);
		await fs.mkdir(path.dirname(backupAbs), { recursive: true });
		await fs.copyFile(absPath, backupAbs);
		this.backedUpFiles.set(key, { originalAbs: absPath, backupAbs });
		return true;
	}

	async writeUtf8(absPath: string, content: string): Promise<void> {
		const rel = path.relative(this.srcDir, absPath).replace(/\\/g, '/');
		if (this.onBeforeWriteFile) {
			await this.onBeforeWriteFile(absPath, rel);
		}
		const existed = await this.backupExistingFile(absPath);
		if (!existed) {
			await this.ensureDirTracked(path.dirname(absPath));
			this.createdFiles.push(absPath);
			this.createdFileSet.add(normalizeLockKey(absPath));
		}
		await fs.writeFile(absPath, content, 'utf8');
		this.touchedSet.add(absPath);
	}

	async copyFile(srcAbs: string, dstAbs: string): Promise<void> {
		const rel = path.relative(this.srcDir, dstAbs).replace(/\\/g, '/');
		if (this.onBeforeWriteFile) {
			await this.onBeforeWriteFile(dstAbs, rel);
		}
		const existed = await this.backupExistingFile(dstAbs);
		if (!existed) {
			await this.ensureDirTracked(path.dirname(dstAbs));
			this.createdFiles.push(dstAbs);
			this.createdFileSet.add(normalizeLockKey(dstAbs));
		}
		await fs.copyFile(srcAbs, dstAbs);
		this.touchedSet.add(dstAbs);
	}

	async removeFile(absPath: string): Promise<void> {
		const rel = path.relative(this.srcDir, absPath).replace(/\\/g, '/');
		if (this.onBeforeWriteFile) {
			await this.onBeforeWriteFile(absPath, rel);
		}
		const existed = await this.backupExistingFile(absPath);
		if (existed) {
			await fs.unlink(absPath);
			this.touchedSet.add(absPath);
		}
	}

	async removeDirectory(absDir: string): Promise<void> {
		let exists = false;
		try {
			exists = (await fs.stat(absDir)).isDirectory();
		} catch {
			exists = false;
		}
		if (!exists) {
			return;
		}
		const rel = path.relative(this.srcDir, absDir).replace(/\\/g, '/');
		if (this.onBeforeWriteFile) {
			await this.onBeforeWriteFile(absDir, rel);
		}
		this.backupSeq += 1;
		const backupAbs = path.join(this.backupDir, 'deleted', `${String(this.backupSeq).padStart(5, '0')}_${path.basename(absDir)}`);
		await copyDirectoryRecursiveAsync(absDir, backupAbs);
		this.backedUpDirs.push({ originalAbs: absDir, backupAbs });
		await fs.rm(absDir, { recursive: true, force: true });
		this.touchedSet.add(absDir);
	}

	async rollback(): Promise<void> {
		// 1. Удаляем вновь созданные файлы
		for (let i = this.createdFiles.length - 1; i >= 0; i -= 1) {
			await fs.rm(this.createdFiles[i], { force: true }).catch(() => undefined);
		}

		// 2. Восстанавливаем удалённые каталоги
		for (let i = this.backedUpDirs.length - 1; i >= 0; i -= 1) {
			const entry = this.backedUpDirs[i];
			await fs.rm(entry.originalAbs, { recursive: true, force: true }).catch(() => undefined);
			await moveOrCopyDirExdevSafe(entry.backupAbs, entry.originalAbs);
		}

		// 3. Восстанавливаем резервные копии изменённых/удалённых файлов (EXDEV-safe)
		const entries = [...this.backedUpFiles.values()];
		for (let i = entries.length - 1; i >= 0; i -= 1) {
			const entry = entries[i];
			await restoreFileExdevSafe(entry.backupAbs, entry.originalAbs);
		}

		// 4. Удаляем вновь созданные пустые каталоги в обратном порядке
		for (let i = this.createdDirs.length - 1; i >= 0; i -= 1) {
			await fs.rmdir(this.createdDirs[i]).catch(() => undefined);
		}
	}
}

async function copyDirectoryRecursiveAsync(srcDir: string, dstDir: string): Promise<void> {
	await fs.mkdir(dstDir, { recursive: true });
	const entries = await fs.readdir(srcDir, { withFileTypes: true });
	for (const entry of entries) {
		const s = path.join(srcDir, entry.name);
		const d = path.join(dstDir, entry.name);
		if (entry.isDirectory()) {
			await copyDirectoryRecursiveAsync(s, d);
		} else if (entry.isFile()) {
			await fs.copyFile(s, d);
		}
	}
}

/**
 * Перемещает файл обратно с безопасным fallback на copy+unlink при `EXDEV` (разные тома).
 */
export async function restoreFileExdevSafe(backupPath: string, targetPath: string): Promise<void> {
	await fs.mkdir(path.dirname(targetPath), { recursive: true });
	try {
		await fs.rename(backupPath, targetPath);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException)?.code;
		if (code === 'EXDEV' || code === 'EPERM' || code === 'EBUSY' || code === 'EEXIST') {
			await fs.copyFile(backupPath, targetPath);
			await fs.unlink(backupPath).catch(() => undefined);
			return;
		}
		throw err;
	}
}

async function moveOrCopyDirExdevSafe(srcDir: string, dstDir: string): Promise<void> {
	await fs.mkdir(path.dirname(dstDir), { recursive: true });
	try {
		await fs.rename(srcDir, dstDir);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException)?.code;
		if (code === 'EXDEV' || code === 'EPERM' || code === 'EBUSY' || code === 'EEXIST') {
			await copyDirectoryRecursiveAsync(srcDir, dstDir);
			await fs.rm(srcDir, { recursive: true, force: true }).catch(() => undefined);
			return;
		}
		throw err;
	}
}

async function listRelFilesRecursive(rootDir: string, relBase = ''): Promise<string[]> {
	const entries = await fs.readdir(rootDir, { withFileTypes: true }).catch(() => [] as fssync.Dirent[]);
	entries.sort((a, b) => a.name.localeCompare(b.name));
	const out: string[] = [];
	for (const entry of entries) {
		const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
		const full = path.join(rootDir, entry.name);
		if (entry.isDirectory()) {
			out.push(...(await listRelFilesRecursive(full, rel)));
		} else if (entry.isFile()) {
			out.push(rel);
		}
	}
	return out;
}

function detectEol(text: string): string {
	return text.includes('\r\n') ? '\r\n' : '\n';
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mutateConfigurationMdoRefs(
	xmlText: string,
	additions: ReadonlyArray<{ readonly configTag: string; readonly refValue: string }>,
	removals: ReadonlyArray<{ readonly configTag: string; readonly refValue: string }>
): string {
	let updated = xmlText;
	const eol = detectEol(updated);

	for (const rem of removals) {
		const re = new RegExp(
			`^[ \\t]*<${escapeRegex(rem.configTag)}>${escapeRegex(rem.refValue)}</${escapeRegex(rem.configTag)}>\\r?\\n?`,
			'gm'
		);
		updated = updated.replace(re, '');
	}

	for (const add of additions) {
		const exactTag = `<${add.configTag}>${escapeXml(add.refValue)}</${add.configTag}>`;
		if (updated.includes(exactTag)) {
			continue;
		}
		const closeTag = '</mdclass:Configuration>';
		const closeIdx = updated.lastIndexOf(closeTag);
		if (closeIdx < 0) {
			continue;
		}
		const existingRe = new RegExp(
			`^[ \\t]*<${escapeRegex(add.configTag)}>[^<]+</${escapeRegex(add.configTag)}>`,
			'gm'
		);
		const matches = Array.from(updated.matchAll(existingRe));
		if (matches.length > 0) {
			const last = matches[matches.length - 1];
			const pos = (last.index ?? 0) + last[0].length;
			updated = `${updated.slice(0, pos)}${eol}  ${exactTag}${updated.slice(pos)}`;
		} else {
			updated = `${updated.slice(0, closeIdx)}  ${exactTag}${eol}${updated.slice(closeIdx)}`;
		}
	}

	return updated;
}

interface XmlTagBlock {
	readonly start: number;
	readonly end: number;
	readonly text: string;
	readonly uuid?: string;
	readonly name?: string;
}

function findDirectTagBlocks(xml: string, tagName: string): XmlTagBlock[] {
	const blocks: XmlTagBlock[] = [];
	const openRe = new RegExp(`<${escapeRegex(tagName)}(?=[\\s/>])[^>]*>`, 'g');
	let m: RegExpExecArray | null;

	while ((m = openRe.exec(xml)) !== null) {
		const start = m.index;
		const openTag = m[0];
		if (openTag.endsWith('/>')) {
			const end = start + openTag.length;
			const uuid = /\buuid="([^"]+)"/.exec(openTag)?.[1] ?? /\bid="([^"]+)"/.exec(openTag)?.[1];
			blocks.push({ start, end, text: openTag, uuid });
			continue;
		}

		// Поиск парного закрывающего тега с учётом вложенности
		let depth = 1;
		let pos = start + openTag.length;
		const nestedRe = new RegExp(`<(\\/)?${escapeRegex(tagName)}(?=[\\s/>])[^>]*>`, 'g');
		nestedRe.lastIndex = pos;
		let nm: RegExpExecArray | null;
		let end = -1;
		while ((nm = nestedRe.exec(xml)) !== null) {
			const isClosing = nm[1] === '/';
			const isSelf = nm[0].endsWith('/>');
			if (isClosing) {
				depth -= 1;
				if (depth === 0) {
					end = nm.index + nm[0].length;
					break;
				}
			} else if (!isSelf) {
				depth += 1;
			}
		}
		if (end < 0) {
			continue;
		}
		const text = xml.slice(start, end);
		const uuid = /\buuid="([^"]+)"/.exec(openTag)?.[1] ?? /\bid="([^"]+)"/.exec(openTag)?.[1];
		const nameMatch = /<name>([^<]*)<\/name>/.exec(text);
		blocks.push({
			start,
			end,
			text,
			uuid,
			name: nameMatch?.[1]?.trim(),
		});
		openRe.lastIndex = end;
	}
	return blocks;
}

function replaceOrDeleteDirectTagBlock(
	xml: string,
	tagName: string,
	replacementBlock: string | undefined,
	eol: string
): string {
	const blocks = findDirectTagBlocks(xml, tagName);
	if (blocks.length === 0) {
		if (!replacementBlock) {
			return xml;
		}
		const rootCloseIdx = xml.lastIndexOf('</mdclass:');
		if (rootCloseIdx < 0) {
			return xml;
		}
		return `${xml.slice(0, rootCloseIdx)}  ${replacementBlock.trimStart()}${eol}${xml.slice(rootCloseIdx)}`;
	}
	const first = blocks[0];
	const last = blocks[blocks.length - 1];
	if (!replacementBlock) {
		let start = first.start;
		let end = last.end;
		while (start > 0 && (xml[start - 1] === ' ' || xml[start - 1] === '\t')) {
			start -= 1;
		}
		if (xml.slice(end, end + 2) === '\r\n') {
			end += 2;
		} else if (xml[end] === '\n') {
			end += 1;
		}
		return `${xml.slice(0, start)}${xml.slice(end)}`;
	}
	return `${xml.slice(0, first.start)}${replacementBlock}${xml.slice(last.end)}`;
}

function matchBlockForChild(
	blocks: readonly XmlTagBlock[],
	item: { readonly id: string; readonly name: string; readonly uuid?: string }
): XmlTagBlock | undefined {
	if (item.uuid) {
		const uLower = item.uuid.toLowerCase();
		const byUuid = blocks.find((b) => b.uuid?.toLowerCase() === uLower);
		if (byUuid) {
			return byUuid;
		}
	}
	const nLower = item.name.toLowerCase();
	return blocks.find((b) => b.name?.toLowerCase() === nLower) ?? blocks.find((b) => b.name?.toLowerCase() === item.id.toLowerCase());
}

function resolveEffectiveSubRule(itemRule: MergeRule, nodeRule: MergeRule): 'TAKE_MAIN' | 'TAKE_OTHER' {
	if (itemRule === 'TAKE_OTHER') {
		return 'TAKE_OTHER';
	}
	if (itemRule === 'TAKE_MAIN' || itemRule === 'SKIP') {
		return 'TAKE_MAIN';
	}
	if (nodeRule === 'TAKE_OTHER' || nodeRule === 'MERGE_PREFER_OTHER') {
		return 'TAKE_OTHER';
	}
	return 'TAKE_MAIN';
}

function applyMdoSurgicalMerge(params: {
	readonly mainXml: string;
	readonly otherXml: string;
	readonly properties: readonly MdoPropertyDiffEntry[];
	readonly childCollections: readonly MdoChildCollectionDiff[];
	readonly nodeRule: MergeRule;
	readonly savedDeep?: SerializedObjectMergeSetting;
}): string {
	let result = params.mainXml;
	const eol = detectEol(result);

	const savedPropMap = new Map((params.savedDeep?.properties ?? []).map((p) => [p.key, p.mergeRule]));
	for (const prop of params.properties) {
		const rawRule = savedPropMap.get(prop.key) ?? prop.mergeRule;
		if (resolveEffectiveSubRule(rawRule, params.nodeRule) !== 'TAKE_OTHER') {
			continue;
		}
		const otherBlocks = findDirectTagBlocks(params.otherXml, prop.key);
		const otherBlock = otherBlocks.length > 0 ? otherBlocks.map((b) => b.text).join(`${eol}  `) : undefined;
		result = replaceOrDeleteDirectTagBlock(result, prop.key, otherBlock, eol);
	}

	const savedCollMap = new Map((params.savedDeep?.childCollections ?? []).map((c) => [c.collectionKey, c]));
	for (const col of params.childCollections) {
		const savedCol = savedCollMap.get(col.collectionKey);
		const savedItemMap = new Map((savedCol?.items ?? []).map((i) => [i.id, i.mergeRule]));

		for (const item of col.items) {
			const rawRule = savedItemMap.get(item.id) ?? item.mergeRule;
			if (resolveEffectiveSubRule(rawRule, params.nodeRule) !== 'TAKE_OTHER') {
				continue;
			}
			const mainBlocks = findDirectTagBlocks(result, col.collectionKey);
			const otherBlocks = findDirectTagBlocks(params.otherXml, col.collectionKey);

			const mainMatch = matchBlockForChild(mainBlocks, {
				id: item.id,
				name: item.name,
				uuid: item.uuidMain,
			});
			const otherMatch = matchBlockForChild(otherBlocks, {
				id: item.id,
				name: item.name,
				uuid: item.uuidOther,
			});

			if (mainMatch && otherMatch) {
				result = `${result.slice(0, mainMatch.start)}${otherMatch.text}${result.slice(mainMatch.end)}`;
			} else if (!mainMatch && otherMatch) {
				if (mainBlocks.length > 0) {
					const last = mainBlocks[mainBlocks.length - 1];
					result = `${result.slice(0, last.end)}${eol}  ${otherMatch.text}${result.slice(last.end)}`;
				} else {
					const rootCloseIdx = result.lastIndexOf('</mdclass:');
					if (rootCloseIdx >= 0) {
						result = `${result.slice(0, rootCloseIdx)}  ${otherMatch.text}${eol}${result.slice(rootCloseIdx)}`;
					}
				}
			} else if (mainMatch && !otherMatch) {
				let start = mainMatch.start;
				let end = mainMatch.end;
				while (start > 0 && (result[start - 1] === ' ' || result[start - 1] === '\t')) {
					start -= 1;
				}
				if (result.slice(end, end + 2) === '\r\n') {
					end += 2;
				} else if (result[end] === '\n') {
					end += 1;
				}
				result = `${result.slice(0, start)}${result.slice(end)}`;
			}
		}
	}

	return result;
}

function applyRightsSurgicalMerge(params: {
	readonly mainXml: string;
	readonly otherXml: string;
	readonly flags: readonly MdoPropertyDiffEntry[];
	readonly rows: readonly RightsTabularDiffRow[];
	readonly nodeRule: MergeRule;
	readonly savedDeep?: SerializedObjectMergeSetting;
}): string {
	let result = params.mainXml;
	const eol = detectEol(result);

	const savedFlagMap = new Map((params.savedDeep?.rights?.flags ?? []).map((f) => [f.key, f.mergeRule]));
	for (const f of params.flags) {
		const rawRule = savedFlagMap.get(f.key) ?? f.mergeRule;
		if (resolveEffectiveSubRule(rawRule, params.nodeRule) !== 'TAKE_OTHER') {
			continue;
		}
		if (f.otherValue !== undefined) {
			const re = new RegExp(`<${escapeRegex(f.key)}>[^<]*</${escapeRegex(f.key)}>`);
			if (re.test(result)) {
				result = result.replace(re, `<${f.key}>${escapeXml(f.otherValue)}</${f.key}>`);
			}
		}
	}

	const savedRowMap = new Map((params.savedDeep?.rights?.rows ?? []).map((r) => [r.id, r.mergeRule]));
	for (const row of params.rows) {
		const rawRule = savedRowMap.get(row.id) ?? row.mergeRule;
		if (resolveEffectiveSubRule(rawRule, params.nodeRule) !== 'TAKE_OTHER') {
			continue;
		}
		// Извлекаем блок <right> из otherXml для row.objectName + row.rightName
		const otherObjBlocks = findDirectTagBlocks(params.otherXml, 'object');
		const otherObj = otherObjBlocks.find((b) => new RegExp(`<name>\\s*${escapeRegex(row.objectName)}\\s*</name>`).test(b.text));
		const otherRight = otherObj
			? findDirectTagBlocks(otherObj.text, 'right').find((r) => new RegExp(`<name>\\s*${escapeRegex(row.rightName)}\\s*</name>`).test(r.text))
			: undefined;

		const mainObjBlocks = findDirectTagBlocks(result, 'object');
		const mainObj = mainObjBlocks.find((b) => new RegExp(`<name>\\s*${escapeRegex(row.objectName)}\\s*</name>`).test(b.text));

		if (mainObj) {
			const mainRight = findDirectTagBlocks(mainObj.text, 'right').find((r) =>
				new RegExp(`<name>\\s*${escapeRegex(row.rightName)}\\s*</name>`).test(r.text)
			);
			if (mainRight && otherRight) {
				const updatedObj = `${mainObj.text.slice(0, mainRight.start)}${otherRight.text}${mainObj.text.slice(mainRight.end)}`;
				result = `${result.slice(0, mainObj.start)}${updatedObj}${result.slice(mainObj.end)}`;
			} else if (!mainRight && otherRight) {
				const objClose = mainObj.text.lastIndexOf('</object>');
				if (objClose >= 0) {
					const updatedObj = `${mainObj.text.slice(0, objClose)}  ${otherRight.text}${eol}  ${mainObj.text.slice(objClose)}`;
					result = `${result.slice(0, mainObj.start)}${updatedObj}${result.slice(mainObj.end)}`;
				}
			} else if (mainRight && !otherRight) {
				const updatedObj = `${mainObj.text.slice(0, mainRight.start)}${mainObj.text.slice(mainRight.end)}`;
				result = `${result.slice(0, mainObj.start)}${updatedObj}${result.slice(mainObj.end)}`;
			}
		} else if (otherObj && otherRight) {
			const closeIdx = result.lastIndexOf('</Rights>');
			if (closeIdx >= 0) {
				const newObj = `  <object>${eol}    <name>${escapeXml(row.objectName)}</name>${eol}    ${otherRight.text}${eol}  </object>${eol}`;
				result = `${result.slice(0, closeIdx)}${newObj}${result.slice(closeIdx)}`;
			}
		}
	}

	return result;
}

function applyPredefinedSurgicalMerge(params: {
	readonly mainXml: string;
	readonly otherXml: string;
	readonly rows: readonly PredefinedTabularDiffRow[];
	readonly nodeRule: MergeRule;
	readonly savedDeep?: SerializedObjectMergeSetting;
	readonly isEdtMdoEmbedded: boolean;
}): string {
	let result = params.mainXml;
	const eol = detectEol(result);
	const itemTag = params.isEdtMdoEmbedded ? 'items' : 'Item';
	const nameTag = params.isEdtMdoEmbedded ? 'name' : 'Name';

	const savedRowMap = new Map((params.savedDeep?.predefined?.rows ?? []).map((r) => [r.id, r.mergeRule]));

	for (const row of params.rows) {
		const rawRule = savedRowMap.get(row.id) ?? row.mergeRule;
		if (resolveEffectiveSubRule(rawRule, params.nodeRule) !== 'TAKE_OTHER') {
			continue;
		}
		const matchByRow = (blocks: readonly XmlTagBlock[], uuid?: string): XmlTagBlock | undefined => {
			if (uuid) {
				const u = uuid.toLowerCase();
				const byId = blocks.find((b) => b.uuid?.toLowerCase() === u);
				if (byId) {
					return byId;
				}
			}
			const nmRe = new RegExp(`<${nameTag}>\\s*${escapeRegex(row.name)}\\s*</${nameTag}>`);
			return blocks.find((b) => nmRe.test(b.text));
		};

		const otherBlocks = findDirectTagBlocks(params.otherXml, itemTag);
		const mainBlocks = findDirectTagBlocks(result, itemTag);
		const otherMatch = matchByRow(otherBlocks, row.uuidOther);
		const mainMatch = matchByRow(mainBlocks, row.uuidMain);

		if (mainMatch && otherMatch) {
			result = `${result.slice(0, mainMatch.start)}${otherMatch.text}${result.slice(mainMatch.end)}`;
		} else if (!mainMatch && otherMatch) {
			if (mainBlocks.length > 0) {
				const last = mainBlocks[mainBlocks.length - 1];
				result = `${result.slice(0, last.end)}${eol}    ${otherMatch.text}${result.slice(last.end)}`;
			} else if (params.isEdtMdoEmbedded) {
				const predClose = result.lastIndexOf('</predefined>');
				if (predClose >= 0) {
					result = `${result.slice(0, predClose)}  ${otherMatch.text}${eol}  ${result.slice(predClose)}`;
				} else {
					const rootClose = result.lastIndexOf('</mdclass:');
					if (rootClose >= 0) {
						result = `${result.slice(0, rootClose)}  <predefined>${eol}    ${otherMatch.text}${eol}  </predefined>${eol}${result.slice(rootClose)}`;
					}
				}
			} else {
				const closeIdx = result.lastIndexOf('</PredefinedData>');
				if (closeIdx >= 0) {
					result = `${result.slice(0, closeIdx)}  ${otherMatch.text}${eol}${result.slice(closeIdx)}`;
				}
			}
		} else if (mainMatch && !otherMatch) {
			result = `${result.slice(0, mainMatch.start)}${result.slice(mainMatch.end)}`;
		}
	}

	return result;
}

function resolveSectionMergedText(
	sec: BslComparedSection,
	nodeRule: MergeRule,
	savedSectionRule: MergeRule | undefined,
	allowConflictMarkers: boolean
): string | undefined {
	const effective = savedSectionRule && savedSectionRule !== 'UNDECIDED'
		? savedSectionRule
		: sec.mergeRule !== 'UNDECIDED'
			? sec.mergeRule
			: nodeRule;

	if (effective === 'TAKE_MAIN' || effective === 'SKIP') {
		return sec.mainText;
	}
	if (effective === 'TAKE_OTHER') {
		return sec.otherText;
	}
	if (effective === 'MERGE_PREFER_MAIN' || effective === 'MERGE_PREFER_OTHER') {
		const preferOther = effective === 'MERGE_PREFER_OTHER';
		if (sec.hunks.length === 0) {
			return preferOther ? sec.otherText || sec.mainText : sec.mainText || sec.otherText;
		}
		if (!sec.conflicting) {
			return sec.mergedText;
		}
		const lines = sec.mergedText.split('\n');
		const out: string[] = [];
		let i = 0;
		while (i < lines.length) {
			if (lines[i].startsWith('<<<<<<< ')) {
				const mainPart: string[] = [];
				const otherPart: string[] = [];
				let inOther = false;
				i += 1;
				while (i < lines.length && !lines[i].startsWith('>>>>>>> ')) {
					if (lines[i] === '=======') {
						inOther = true;
					} else if (inOther) {
						otherPart.push(lines[i]);
					} else {
						mainPart.push(lines[i]);
					}
					i += 1;
				}
				out.push(...(preferOther ? otherPart : mainPart));
				i += 1;
				continue;
			}
			out.push(lines[i]);
			i += 1;
		}
		return out.join('\n');
	}

	if (effective === 'MERGE') {
		if (!sec.conflicting || allowConflictMarkers) {
			return sec.mergedText;
		}
		throw new Error(`Неразрешённый конфликт BSL в секции «${sec.name}». Выберите правило или отредактируйте результат вручную.`);
	}

	return sec.mainText;
}

function resolveBslMergedContent(params: {
	readonly node: CompareNodeDto;
	readonly relPath: string;
	readonly mainText: string;
	readonly otherText: string;
	readonly sections: readonly BslComparedSection[];
	readonly hasConflicts: boolean;
	readonly autoMergedText: string;
	readonly savedDeep?: SerializedObjectMergeSetting;
	readonly allowConflictMarkers: boolean;
}): string {
	const { node, relPath, mainText, otherText, sections, hasConflicts, autoMergedText, savedDeep, allowConflictMarkers } = params;
	const customFromFiles = node.customMergedFiles?.[relPath] ?? savedDeep?.customMergedFiles?.[relPath];
	if (customFromFiles !== undefined) {
		return customFromFiles;
	}
	if (node.mergeRule === 'CUSTOM_MERGE' && node.customMergedText !== undefined) {
		return node.customMergedText;
	}
	if (node.mergeRule === 'TAKE_OTHER') {
		return otherText;
	}
	if (node.mergeRule === 'TAKE_MAIN' || node.mergeRule === 'SKIP') {
		return mainText;
	}

	const savedBsl = savedDeep?.bslFiles?.find((b) => b.relPath.toLowerCase() === relPath.toLowerCase());
	if (savedBsl?.customMergedText !== undefined) {
		return savedBsl.customMergedText;
	}

	const savedSecMap = new Map((savedBsl?.sections ?? []).map((s) => [s.id.toLowerCase(), s.mergeRule]));

	if (sections.length > 0) {
		const blocks: string[] = [];
		for (const sec of sections) {
			const merged = resolveSectionMergedText(
				sec,
				node.mergeRule,
				savedSecMap.get(sec.id.toLowerCase()),
				allowConflictMarkers
			);
			if (merged !== undefined && merged !== '') {
				blocks.push(merged);
			}
		}
		return blocks.join('\n\n');
	}

	if (node.mergeRule === 'MERGE_PREFER_MAIN') {
		if (!hasConflicts) {
			return autoMergedText;
		}
		return mainText;
	}
	if (node.mergeRule === 'MERGE_PREFER_OTHER') {
		if (!hasConflicts) {
			return autoMergedText;
		}
		return otherText;
	}
	if (!hasConflicts || allowConflictMarkers) {
		return autoMergedText;
	}
	throw new Error(`Неразрешённый конфликт BSL в файле «${relPath}» объекта «${node.id}».`);
}

function isMutatingRule(rule: MergeRule): boolean {
	return rule !== 'SKIP' && rule !== 'TAKE_MAIN' && rule !== 'UNDECIDED';
}

async function readOptionalUtf8(filePath: string): Promise<string | undefined> {
	try {
		return await fs.readFile(filePath, 'utf8');
	} catch {
		return undefined;
	}
}

async function invalidateMetadataIndexV1(projectRoot: string): Promise<void> {
	const indexV1Dir = path.join(projectRoot, AGT_METADATA_INDEX_V1_REL_DIR);
	await fs.rm(indexV1Dir, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Атомарно применяет принятые правила объединения из `CompareSession` к главному проекту EDT `src/`.
 */
export async function executeMerge(
	session: CompareSession,
	options: ExecuteMergeOptions = {}
): Promise<ExecuteMergeResult> {
	const startedAt = Date.now();
	const mainSrcDir = path.resolve(session.mainSource.srcDir);
	const mainProjectRoot = path.resolve(session.mainSource.projectRoot);
	const otherSrcDir = path.resolve(session.otherSource.srcDir);
	const lockKey = normalizeLockKey(mainSrcDir);

	if (activeMergeLocks.has(lockKey)) {
		throw new Error(`Объединение для проекта «${mainSrcDir}» уже выполняется.`);
	}
	if (session.options.readOnly) {
		throw new Error('Невозможно выполнить объединение: сессия открыта в режиме «Только просмотр».');
	}

	activeMergeLocks.add(lockKey);
	try {
		try {
			const st = await fs.stat(mainSrcDir);
			if (!st.isDirectory()) {
				throw new Error(`Целевой каталог EDT src/ не найден: ${mainSrcDir}`);
			}
		} catch {
			throw new Error(`Целевой каталог EDT src/ не найден: ${mainSrcDir}`);
		}

		const allowMainDelete = options.allowMainDelete ?? Boolean(session.options.allowDeleteMainObjects);
		const allowLockedEdits = Boolean(options.allowLockedEdits);
		const strictLockedGuard = Boolean(options.strictLockedGuard);
		const failOnUndecided = Boolean(options.failOnUndecided);
		const allowConflictMarkers = Boolean(options.allowConflictMarkers);

		const undecidedNodeIds: string[] = [];
		const skippedLockedNodeIds: string[] = [];
		const warnings: string[] = [];

		// Предварительная проверка правил и dirty-файлов ДО записи на диск
		const candidateDirtyPaths = new Set<string>([
			path.join(mainSrcDir, 'Configuration', 'Configuration.mdo'),
			path.join(mainSrcDir, 'Configuration', 'Configuration.distr'),
		]);

		for (const node of session.nodes) {
			if (node.mergeRule === 'UNDECIDED') {
				undecidedNodeIds.push(node.id);
				continue;
			}
			if (!isMutatingRule(node.mergeRule) || node.status === 'IDENTICAL') {
				continue;
			}
			if (node.supportState === 'locked' && !allowLockedEdits) {
				if (strictLockedGuard) {
					throw new Error(
						`Объект «${node.id}» находится на закрытой поддержке поставщика (locked). Подтвердите редактирование замкнутых объектов (allowLockedEdits: true).`
					);
				}
				skippedLockedNodeIds.push(node.id);
				warnings.push(`Пропущен объект на закрытой поддержке поставщика (locked): ${node.id}`);
				continue;
			}
			if (node.dirRelPathMain) {
				const objDir = path.join(mainSrcDir, node.dirRelPathMain);
				candidateDirtyPaths.add(objDir);
				if (node.mdoRelPathMain) {
					candidateDirtyPaths.add(path.join(mainSrcDir, node.mdoRelPathMain));
				}
				for (const f of session.mainSnapshot.byId.get(`${node.mdType}.${node.name}`)?.files ?? []) {
					candidateDirtyPaths.add(path.join(objDir, f.relPath));
				}
			}
			if (node.dirRelPathOther) {
				const objDir = path.join(mainSrcDir, node.dirRelPathOther);
				candidateDirtyPaths.add(objDir);
				for (const f of session.otherSnapshot.byId.get(`${node.mdType}.${node.otherName ?? node.name}`)?.files ?? []) {
					candidateDirtyPaths.add(path.join(objDir, f.relPath));
				}
			}
		}

		if (failOnUndecided && undecidedNodeIds.length > 0) {
			throw new Error(`Остались неразрешённые узлы (${undecidedNodeIds.length}): ${undecidedNodeIds.slice(0, 5).join(', ')}`);
		}

		if (options.checkDirtyFiles) {
			const dirty = await options.checkDirtyFiles([...candidateDirtyPaths]);
			if (dirty.length > 0) {
				throw new Error(`В редакторе есть несохранённые файлы (${dirty.length}): ${dirty.join(', ')}`);
			}
		}

		const backupDir = options.backupBaseDir
			? path.resolve(options.backupBaseDir)
			: path.join(mainProjectRoot, PROJECT_STATE_DIR, 'compare-backups', session.id);

		const tx = new AtomicMergeTransaction(mainSrcDir, backupDir, options.onBeforeWriteFile);
		await tx.init();

		const items: MergeExecutedItem[] = [];
		const addedConfigRefs: Array<{ readonly configTag: string; readonly refValue: string }> = [];
		const removedConfigRefs: Array<{ readonly configTag: string; readonly refValue: string }> = [];
		const lockedSkipSet = new Set(skippedLockedNodeIds);

		let addedCount = 0;
		let updatedCount = 0;
		let deletedCount = 0;
		let skippedCount = 0;

		const totalNodes = session.nodes.length;

		try {
			// Сначала обрабатываем Configuration.Configuration (если выбран), затем остальные объекты, чтобы правки Configuration.mdo от новых/удалённых объектов не потерялись
			const orderedNodes = [...session.nodes].sort((a, b) => {
				if (a.mdType === 'Configuration' && b.mdType !== 'Configuration') {
					return -1;
				}
				if (b.mdType === 'Configuration' && a.mdType !== 'Configuration') {
					return 1;
				}
				return 0;
			});

			for (let idx = 0; idx < orderedNodes.length; idx += 1) {
				const node = orderedNodes[idx];
				options.onProgress?.({
					completed: idx,
					total: totalNodes,
					nodeId: node.id,
					message: `Применение ${node.id}…`,
				});

				if (
					node.status === 'IDENTICAL' ||
					node.mergeRule === 'SKIP' ||
					node.mergeRule === 'TAKE_MAIN' ||
					node.mergeRule === 'UNDECIDED' ||
					lockedSkipSet.has(node.id)
				) {
					skippedCount += 1;
					items.push({
						nodeId: node.id,
						mdType: node.mdType,
						name: node.name,
						action: 'skipped',
						mergeRule: node.mergeRule,
						touchedFiles: [],
					});
					continue;
				}

				const touchedBefore = tx.touchedFiles.length;

				// 1. Добавление нового объекта из Other
				if ((node.status === 'ADDED_IN_OTHER' || node.status === 'ONLY_OTHER') && node.dirRelPathOther) {
					if (!isMutatingRule(node.mergeRule)) {
						skippedCount += 1;
						continue;
					}
					const srcObjDir = path.join(otherSrcDir, node.dirRelPathOther);
					const dstObjDir = path.join(mainSrcDir, node.dirRelPathOther);
					const relFiles = await listRelFilesRecursive(srcObjDir);
					for (const rel of relFiles) {
						const customText = node.customMergedFiles?.[rel];
						if (customText !== undefined) {
							await tx.writeUtf8(path.join(dstObjDir, rel), customText);
						} else {
							await tx.copyFile(path.join(srcObjDir, rel), path.join(dstObjDir, rel));
						}
					}
					const configTag = MD_TYPE_TO_CONFIG_TAG[node.mdType];
					const targetName = node.otherName ?? node.name;
					if (configTag && node.mdType !== 'Configuration') {
						addedConfigRefs.push({ configTag, refValue: `${node.mdType}.${targetName}` });
					}
					addedCount += 1;
					items.push({
						nodeId: node.id,
						mdType: node.mdType,
						name: targetName,
						action: 'added',
						mergeRule: node.mergeRule,
						touchedFiles: tx.touchedFiles.slice(touchedBefore),
					});
					continue;
				}

				// 2. Удаление объекта из Main
				if ((node.status === 'DELETED_IN_OTHER' || node.status === 'ONLY_MAIN') && node.mergeRule === 'TAKE_OTHER') {
					if (!allowMainDelete) {
						warnings.push(`Удаление объекта «${node.id}» пропущено (allowMainDelete выключен).`);
						skippedCount += 1;
						items.push({
							nodeId: node.id,
							mdType: node.mdType,
							name: node.name,
							action: 'skipped',
							mergeRule: node.mergeRule,
							touchedFiles: [],
						});
						continue;
					}
					if (node.dirRelPathMain && node.mdType !== 'Configuration') {
						await tx.removeDirectory(path.join(mainSrcDir, node.dirRelPathMain));
						const configTag = MD_TYPE_TO_CONFIG_TAG[node.mdType];
						if (configTag) {
							removedConfigRefs.push({ configTag, refValue: `${node.mdType}.${node.name}` });
						}
						deletedCount += 1;
						items.push({
							nodeId: node.id,
							mdType: node.mdType,
							name: node.name,
							action: 'deleted',
							mergeRule: node.mergeRule,
							touchedFiles: tx.touchedFiles.slice(touchedBefore),
						});
						continue;
					}
				}

				// 3. Обновление существующего объекта
				const mainObjDir = node.dirRelPathMain ? path.join(mainSrcDir, node.dirRelPathMain) : undefined;
				const otherObjDir = node.dirRelPathOther ? path.join(otherSrcDir, node.dirRelPathOther) : undefined;
				if (!mainObjDir) {
					skippedCount += 1;
					continue;
				}

				if (node.mergeRule === 'TAKE_OTHER' && otherObjDir) {
					const mainRelFiles = new Set(await listRelFilesRecursive(mainObjDir));
					const otherRelFiles = await listRelFilesRecursive(otherObjDir);
					const otherSet = new Set(otherRelFiles);
					for (const rel of mainRelFiles) {
						if (!otherSet.has(rel)) {
							await tx.removeFile(path.join(mainObjDir, rel));
						}
					}
					for (const rel of otherRelFiles) {
						await tx.copyFile(path.join(otherObjDir, rel), path.join(mainObjDir, rel));
					}
					updatedCount += 1;
					items.push({
						nodeId: node.id,
						mdType: node.mdType,
						name: node.name,
						action: 'updated',
						mergeRule: node.mergeRule,
						touchedFiles: tx.touchedFiles.slice(touchedBefore),
					});
					continue;
				}

				// CUSTOM_MERGE или MERGE / MERGE_PREFER_MAIN / MERGE_PREFER_OTHER
				const savedDeep = getAppliedDeepSettings(session, node.id);

				if (node.mergeRule === 'CUSTOM_MERGE') {
					const customFiles = node.customMergedFiles ?? savedDeep?.customMergedFiles;
					if (customFiles && Object.keys(customFiles).length > 0) {
						for (const [relPath, content] of Object.entries(customFiles)) {
							const targetAbs = path.join(mainObjDir, relPath);
							const orig = await readOptionalUtf8(targetAbs);
							const eol = orig ? detectEol(orig) : '\n';
							const normalized = eol === '\r\n' ? content.replace(/\r?\n/g, '\r\n') : content.replace(/\r\n/g, '\n');
							await tx.writeUtf8(targetAbs, normalized);
						}
					} else if (node.customMergedText !== undefined) {
						const mainFiles = await listRelFilesRecursive(mainObjDir);
						const bslTarget =
							mainFiles.find((f) => f.toLowerCase() === 'objectmodule.bsl') ??
							mainFiles.find((f) => f.toLowerCase() === 'module.bsl') ??
							mainFiles.find((f) => f.toLowerCase().endsWith('.bsl'));
						if (bslTarget) {
							const targetAbs = path.join(mainObjDir, bslTarget);
							const orig = await readOptionalUtf8(targetAbs);
							const eol = orig ? detectEol(orig) : '\n';
							const normalized =
								eol === '\r\n'
									? node.customMergedText.replace(/\r?\n/g, '\r\n')
									: node.customMergedText.replace(/\r\n/g, '\n');
							await tx.writeUtf8(targetAbs, normalized);
						}
					}

					// Если у узла также есть детальные правила .mdo/прав/прочих BSL-файлов, применяем их тоже
					if (node.deepDetail) {
						await applyDeepDetailChanges({
							tx,
							node,
							mainObjDir,
							otherObjDir,
							mainSrcDir,
							otherSrcDir,
							savedDeep,
							allowConflictMarkers,
							skipRelPaths: new Set(Object.keys(customFiles ?? {}).map((r) => r.toLowerCase())),
						});
					}

					updatedCount += 1;
					items.push({
						nodeId: node.id,
						mdType: node.mdType,
						name: node.name,
						action: 'updated',
						mergeRule: node.mergeRule,
						touchedFiles: tx.touchedFiles.slice(touchedBefore),
					});
					continue;
				}

				// MERGE / MERGE_PREFER_MAIN / MERGE_PREFER_OTHER
				if (!node.deepDetail) {
					await expandNodeDeep(session, node.id);
				}

				await applyDeepDetailChanges({
					tx,
					node,
					mainObjDir,
					otherObjDir,
					mainSrcDir,
					otherSrcDir,
					savedDeep,
					allowConflictMarkers,
					skipRelPaths: new Set(),
				});

				updatedCount += 1;
				items.push({
					nodeId: node.id,
					mdType: node.mdType,
					name: node.name,
					action: 'updated',
					mergeRule: node.mergeRule,
					touchedFiles: tx.touchedFiles.slice(touchedBefore),
				});
			}

			// Обновление Configuration.mdo при добавлении/удалении объектов верхнего уровня
			if (addedConfigRefs.length > 0 || removedConfigRefs.length > 0) {
				const cfgMdoAbs = path.join(mainSrcDir, 'Configuration', 'Configuration.mdo');
				const cfgXml = await readOptionalUtf8(cfgMdoAbs);
				if (cfgXml !== undefined) {
					const mutatedCfg = mutateConfigurationMdoRefs(cfgXml, addedConfigRefs, removedConfigRefs);
					if (mutatedCfg !== cfgXml) {
						await tx.writeUtf8(cfgMdoAbs, mutatedCfg);
					}
				}
			}

			// Опциональное обновление Configuration.distr
			const cfgNode = session.nodeById.get('Configuration.Configuration');
			const shouldUpdateDistr =
				options.updateSupportRules === true ||
				(options.updateSupportRules !== false && cfgNode !== undefined && cfgNode.mergeRule === 'TAKE_OTHER');
			if (shouldUpdateDistr) {
				const otherDistrAbs = path.join(otherSrcDir, 'Configuration', 'Configuration.distr');
				const mainDistrAbs = path.join(mainSrcDir, 'Configuration', 'Configuration.distr');
				try {
					if ((await fs.stat(otherDistrAbs)).isFile()) {
						await tx.copyFile(otherDistrAbs, mainDistrAbs);
					}
				} catch {
					// Configuration.distr отсутствует во втором источнике
				}
			}
		} catch (err) {
			await tx.rollback();
			throw err;
		}

		// Сброс кэшей только после успешного коммита на диск
		invalidateEdtSupportRulesCache(path.join(mainSrcDir, 'Configuration', 'Configuration.distr'));
		invalidateEdtSupportRulesCache();
		invalidateProjectLayout(mainProjectRoot);
		invalidateProjectLayoutsContaining(mainSrcDir);
		await invalidateMetadataIndexV1(mainProjectRoot);
		if (options.onInvalidateCache) {
			await options.onInvalidateCache(mainProjectRoot, tx.touchedFiles);
		}

		options.onProgress?.({
			completed: totalNodes,
			total: totalNodes,
			message: 'Объединение успешно завершено.',
		});

		return {
			sessionId: session.id,
			targetProjectRoot: mainProjectRoot,
			targetSrcDir: mainSrcDir,
			backupDir,
			appliedCount: addedCount + updatedCount + deletedCount,
			addedCount,
			updatedCount,
			deletedCount,
			skippedCount,
			skippedLockedNodeIds,
			undecidedNodeIds,
			touchedFiles: tx.touchedFiles,
			items,
			warnings,
			durationMs: Date.now() - startedAt,
		};
	} finally {
		activeMergeLocks.delete(lockKey);
	}
}

async function applyDeepDetailChanges(params: {
	readonly tx: AtomicMergeTransaction;
	readonly node: CompareNodeDto;
	readonly mainObjDir: string;
	readonly otherObjDir: string | undefined;
	readonly mainSrcDir: string;
	readonly otherSrcDir: string;
	readonly savedDeep: SerializedObjectMergeSetting | undefined;
	readonly allowConflictMarkers: boolean;
	readonly skipRelPaths: ReadonlySet<string>;
}): Promise<void> {
	const { tx, node, mainObjDir, otherObjDir, mainSrcDir, otherSrcDir, savedDeep, allowConflictMarkers, skipRelPaths } = params;
	const detail = node.deepDetail;
	if (!detail) {
		return;
	}

	// 1. .mdo свойства и дочерние коллекции (и встроенный <predefined>, если нет внешнего Predefined.xml)
	const mainMdoAbs = node.mdoRelPathMain ? path.join(mainSrcDir, node.mdoRelPathMain) : undefined;
	const otherMdoAbs = node.mdoRelPathOther ? path.join(otherSrcDir, node.mdoRelPathOther) : undefined;
	if (mainMdoAbs && otherMdoAbs && !skipRelPaths.has(path.basename(mainMdoAbs).toLowerCase())) {
		const [mainMdoXml, otherMdoXml] = await Promise.all([
			readOptionalUtf8(mainMdoAbs),
			readOptionalUtf8(otherMdoAbs),
		]);
		if (mainMdoXml !== undefined && otherMdoXml !== undefined) {
			let updatedMdo = mainMdoXml;
			if (detail.properties.length > 0 || detail.childCollections.length > 0) {
				updatedMdo = applyMdoSurgicalMerge({
					mainXml: updatedMdo,
					otherXml: otherMdoXml,
					properties: detail.properties,
					childCollections: detail.childCollections,
					nodeRule: node.mergeRule,
					savedDeep,
				});
			}
			const hasExternalPredefined = fssync.existsSync(path.join(mainObjDir, 'Ext', 'Predefined.xml')) ||
				(otherObjDir ? fssync.existsSync(path.join(otherObjDir, 'Ext', 'Predefined.xml')) : false);
			if (!hasExternalPredefined && detail.predefinedDiff?.hasChanges) {
				updatedMdo = applyPredefinedSurgicalMerge({
					mainXml: updatedMdo,
					otherXml: otherMdoXml,
					rows: detail.predefinedDiff.rows,
					nodeRule: node.mergeRule,
					savedDeep,
					isEdtMdoEmbedded: true,
				});
			}
			if (updatedMdo !== mainMdoXml) {
				await tx.writeUtf8(mainMdoAbs, updatedMdo);
			}
		}
	}

	// 2. Rights.rights
	if (detail.rightsDiff?.hasChanges && otherObjDir && !skipRelPaths.has('rights.rights')) {
		const mainRightsAbs = path.join(mainObjDir, 'Rights.rights');
		const otherRightsAbs = path.join(otherObjDir, 'Rights.rights');
		const [mainRightsXml, otherRightsXml] = await Promise.all([
			readOptionalUtf8(mainRightsAbs),
			readOptionalUtf8(otherRightsAbs),
		]);
		if (mainRightsXml !== undefined && otherRightsXml !== undefined) {
			const updatedRights = applyRightsSurgicalMerge({
				mainXml: mainRightsXml,
				otherXml: otherRightsXml,
				flags: detail.rightsDiff.flags,
				rows: detail.rightsDiff.rows,
				nodeRule: node.mergeRule,
				savedDeep,
			});
			if (updatedRights !== mainRightsXml) {
				await tx.writeUtf8(mainRightsAbs, updatedRights);
			}
		} else if (mainRightsXml === undefined && otherRightsXml !== undefined && node.mergeRule === 'MERGE_PREFER_OTHER') {
			await tx.copyFile(otherRightsAbs, mainRightsAbs);
		}
	}

	// 3. Ext/Predefined.xml
	if (detail.predefinedDiff?.hasChanges && otherObjDir && !skipRelPaths.has('ext/predefined.xml')) {
		const mainPredAbs = path.join(mainObjDir, 'Ext', 'Predefined.xml');
		const otherPredAbs = path.join(otherObjDir, 'Ext', 'Predefined.xml');
		const [mainPredXml, otherPredXml] = await Promise.all([
			readOptionalUtf8(mainPredAbs),
			readOptionalUtf8(otherPredAbs),
		]);
		if (mainPredXml !== undefined && otherPredXml !== undefined) {
			const updatedPred = applyPredefinedSurgicalMerge({
				mainXml: mainPredXml,
				otherXml: otherPredXml,
				rows: detail.predefinedDiff.rows,
				nodeRule: node.mergeRule,
				savedDeep,
				isEdtMdoEmbedded: false,
			});
			if (updatedPred !== mainPredXml) {
				await tx.writeUtf8(mainPredAbs, updatedPred);
			}
		} else if (mainPredXml === undefined && otherPredXml !== undefined && node.mergeRule === 'MERGE_PREFER_OTHER') {
			await tx.copyFile(otherPredAbs, mainPredAbs);
		}
	}

	// 4. BSL-файлы
	for (const bsl of detail.bslFiles) {
		if (skipRelPaths.has(bsl.relPath.toLowerCase())) {
			continue;
		}
		if (bsl.status === 'IDENTICAL' && !node.customMergedFiles?.[bsl.relPath]) {
			continue;
		}
		const targetBslAbs = path.join(mainObjDir, bsl.relPath);
		const origMainRaw = await readOptionalUtf8(targetBslAbs);
		const eol = origMainRaw ? detectEol(origMainRaw) : '\n';
		const mergedContent = resolveBslMergedContent({
			node,
			relPath: bsl.relPath,
			mainText: bsl.compare.mainText,
			otherText: bsl.compare.otherText,
			sections: bsl.compare.sections,
			hasConflicts: bsl.compare.hasConflicts,
			autoMergedText: bsl.compare.autoMergedText,
			savedDeep,
			allowConflictMarkers,
		});
		const finalContent = eol === '\r\n' ? mergedContent.replace(/\r?\n/g, '\r\n') : mergedContent.replace(/\r\n/g, '\n');
		if (origMainRaw === undefined || finalContent !== origMainRaw) {
			await tx.writeUtf8(targetBslAbs, finalContent);
		}
	}

	// 5. Прочие файлы (формы, макеты, справка и др.)
	for (const otherFile of detail.otherFilesDiff) {
		if (skipRelPaths.has(otherFile.relPath.toLowerCase())) {
			continue;
		}
		const customContent = node.customMergedFiles?.[otherFile.relPath] ?? savedDeep?.customMergedFiles?.[otherFile.relPath];
		const mainTargetAbs = path.join(mainObjDir, otherFile.relPath);
		if (customContent !== undefined) {
			await tx.writeUtf8(mainTargetAbs, customContent);
			continue;
		}
		const shouldTakeOther =
			node.mergeRule === 'MERGE_PREFER_OTHER' ||
			(node.mergeRule === 'MERGE' && !otherFile.conflicting && (otherFile.status === 'ADDED_IN_OTHER' || !otherFile.twiceChanged));

		if (!shouldTakeOther) {
			continue;
		}
		if (otherObjDir && otherFile.otherHash) {
			const srcFileAbs = path.join(otherObjDir, otherFile.relPath);
			await tx.copyFile(srcFileAbs, mainTargetAbs);
		} else if (!otherFile.otherHash && otherFile.status === 'DELETED_IN_OTHER') {
			await tx.removeFile(mainTargetAbs);
		}
	}
}
