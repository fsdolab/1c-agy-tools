/**
 * Реестр, локатор и модель представления проектов 1С (`1С: Проекты` / `1С: Проект`).
 *
 * Чистая асинхронная реализация I/O (`fs/promises`, `0` `*Sync(` вызовов):
 * - {@link ProjectStorage} — хранение избранных проектов (`projects.json`) с асинхронными `loadAsync()` / `saveAsync()`
 *   и сохранением синхронного in-memory API;
 * - {@link OneCLocator} — неблокирующая инициализация кэша и асинхронный поиск проектов на диске;
 * - {@link ProjectsStack}, {@link ProjectKinds}, {@link WorkspaceProjectsSource}, декорации, строка состояния,
 *   описания, инициализация и выбор проектов.
 *
 * @module projects/projectRegistryStore
 */

import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { glob } from 'glob';
import * as vscode from 'vscode';
import {
	type CompareOpenArgs,
	type CompareOpenSourceArg,
} from '../../shared/compareCommandContract';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';
import type { StructuredCommandResult } from '../../shared/runtime/executionContracts';
import { isExecutionOptions, isPlainObject } from '../../shared/pipelineCommandCatalog';
import { logger } from '../../shared/runtime/structuredLogger';
import {
	currentRoot,
	listCandidates,
	listProjects,
	onDidChangeCurrentProject,
	onDidChangeProjects,
	outsideProject,
	projectByRoot,
	projectDisplayName,
	projectOverride,
	projectsSnapshot,
	readProjectLaunch,
	refreshProjects,
	selectProject,
	createProjectFile,
	type ProjectLaunch,
	type WorkspaceProjects,
} from '../../shared/workspace/activeProjectState';
import {
	detectProjectKind,
	directoryKey,
	hasAgyProjectMarkers,
	PROJECT_KINDS,
	PROJECT_KIND_LABELS,
	sameOrUnder,
	scanOneCProjectsAsync,
	SOURCE_FORMAT_LABELS,
	type ProjectKind,
	type SourceFormat,
	type SourceRoot,
} from '../../shared/workspace/layoutScanner';
import {
	isFolderRootProject,
	normalizeProjectRoot,
	ProjectFileExistsError,
	projectRootKey,
	projectTargetDir,
	sameProjectRoot,
	type CreateProjectFileOptions,
	type CurrentProjectChange,
	type ProjectCandidate,
	type ProjectCandidateKind,
	type WorkspaceFolderRef,
	type WorkspaceProject,
	type WorkspaceProjectsSnapshot,
} from '../../shared/workspace/projectDiscovery';

const log = logger.scope('projects');

// ============================================================================
// 1. Константы и идентификаторы команд
// ============================================================================

export const FAVORITES_FILENAME = 'projects.json';

/** Источник вызова команды. */
export enum InvocationSource {
	Palette = 0,
	SideBar = 1,
	StatusBar = 2,
}

/** Специальный тег для проектов без тегов. */
export const UNTAGGED_LABEL = '(без тегов)';

export const SELECT_PROJECT_COMMAND = '1c-agy-tools.project.select';
export const INITIALIZE_PROJECT_COMMAND = '1c-agy-tools.project.initialize';

/** Список проектов «1С: Проекты» для открытия в окне. */
export const OPEN_PROJECT_LIST_COMMAND = '1c-agy-tools.projects.listOpen';

export const VIEW_SCHEME = '1c-agy-tools-projects';

// ============================================================================
// 2. Утилиты путей (`0` sync_fs)
// ============================================================================

const homeDir = os.homedir();
const HOME_VAR = '$home';
const HOME_TILDE = '~';

/** Раскрывает `~` и `$home` в начале пути. */
export function expandHomePath(inputPath: string): string {
	if (inputPath.startsWith(HOME_VAR)) {
		return path.normalize(path.join(homeDir, inputPath.slice(HOME_VAR.length)));
	}
	if (inputPath.startsWith(HOME_TILDE)) {
		return path.normalize(path.join(homeDir, inputPath.slice(HOME_TILDE.length)));
	}
	return inputPath;
}

/** Приводит разделители пути к нативным для ОС. */
export function updateWithPathSeparatorStr(item: string): string {
	return path.sep === '\\' ? item.replaceAll('/', '\\') : item.replaceAll('\\', '/');
}

/** Приводит список путей к нативным разделителям ОС. */
export function updateWithPathSeparator(items: string[]): string[] {
	return items.map((p) => updateWithPathSeparatorStr(p));
}

/** Нормализует путь (разделители, `.` и `..`). */
export function normalizePath(p: string): string {
	return path.normalize(p);
}

/** Путь к файлу `projects.json`. */
export function getProjectsFilePath(projectsLocation: string, context: vscode.ExtensionContext): string {
	if (projectsLocation && projectsLocation.trim() !== '') {
		return path.join(expandHomePath(projectsLocation.trim()), FAVORITES_FILENAME);
	}
	return path.join(context.globalStoragePath, FAVORITES_FILENAME);
}

function hasGlobPattern(value: string): boolean {
	return /[*?[\]{}()!]/.test(value);
}

async function isExistingDirectory(targetPath: string): Promise<boolean> {
	try {
		const stat = await fsp.stat(targetPath);
		return stat.isDirectory();
	} catch {
		return false;
	}
}

/**
 * Асинхронно разворачивает `baseFolders`: пути с glob-паттернами (например `D:\dev\*`)
 * заменяются на список реальных каталогов; `~` и `$home` раскрываются.
 */
export async function expandWithGlobPatterns(baseFolders: string[]): Promise<string[]> {
	const resolved: string[] = [];
	for (const base of baseFolders ?? []) {
		const expanded = expandHomePath(base);
		if (hasGlobPattern(expanded)) {
			try {
				const matches = await glob(expanded, { windowsPathsNoEscape: true });
				for (const match of matches) {
					if (await isExistingDirectory(match)) {
						resolved.push(path.normalize(match));
					}
				}
			} catch {
				// игнорируем ошибки glob
			}
		} else if (await isExistingDirectory(expanded)) {
			resolved.push(path.normalize(expanded));
		}
	}
	return resolved;
}

// ============================================================================
// 3. Модель и хранилище избранных проектов (`ProjectStorage`)
// ============================================================================

export interface Project {
	name: string;
	rootPath: string;
	paths: string[];
	tags: string[];
	enabled: boolean;
}

export function createProject(name: string, rootPath: string): Project {
	return {
		name,
		rootPath,
		paths: [],
		tags: [],
		enabled: true,
	};
}

export interface FavoriteEntry {
	label: string;
	description: string;
}

function pathKey(value: string): string {
	return path.resolve(value).replace(/[\\/]+$/, '').toLowerCase();
}

export class ProjectStorage {
	private items: Project[] = [];
	private writeChain: Promise<void> = Promise.resolve();

	constructor(private readonly filePath: string) {}

	add(name: string, rootPath: string): void {
		this.items.push(createProject(name, rootPath));
	}

	remove(name: string): Project | undefined {
		const i = this.findIndex(name);
		return i >= 0 ? this.items.splice(i, 1)[0] : undefined;
	}

	rename(before: string, after: string): void {
		const p = this.find(before);
		if (p) {
			p.name = after;
		}
	}

	setTags(name: string, tags: string[]): void {
		const p = this.find(name);
		if (p) {
			p.tags = tags;
		}
	}

	setEnabled(name: string, enabled: boolean): boolean | undefined {
		const p = this.find(name);
		if (p) {
			p.enabled = enabled;
			return p.enabled;
		}
		return undefined;
	}

	toggleEnabled(name: string): boolean | undefined {
		const p = this.find(name);
		if (p) {
			p.enabled = !p.enabled;
			return p.enabled;
		}
		return undefined;
	}

	hidden(): Project[] {
		return this.items.filter((p) => !p.enabled);
	}

	updatePath(name: string, newPath: string): void {
		const p = this.find(name);
		if (p) {
			p.rootPath = newPath;
		}
	}

	hasName(name: string): boolean {
		return this.findIndex(name) >= 0;
	}

	getByName(name: string): Project | undefined {
		return this.find(name);
	}

	hasPath(rootPath: string, expandPath = false): Project | undefined {
		const norm = pathKey(rootPath);
		for (const p of this.items) {
			const exp = expandHomePath(p.rootPath);
			if (pathKey(exp) === norm) {
				return expandPath ? { ...p, rootPath: exp } : p;
			}
		}
		return undefined;
	}

	count(): number {
		return this.items.length;
	}

	async loadAsync(): Promise<string | undefined> {
		let raw: string;
		try {
			raw = await fsp.readFile(this.filePath, 'utf8');
		} catch (err) {
			const code = (err as NodeJS.ErrnoException | undefined)?.code;
			if (code === 'ENOENT') {
				return undefined;
			}
			return err instanceof Error ? err.message : String(err);
		}
		try {
			const data = JSON.parse(raw) as unknown[];
			if (!Array.isArray(data) || data.length === 0) {
				this.items = [];
				return undefined;
			}
			const first = data[0];
			if (first && typeof first === 'object' && 'label' in (first as object)) {
				this.items = (data as Array<{ label: string; description: string }>).map((el) =>
					createProject(el.label, el.description)
				);
				await this.saveAsync();
			} else {
				this.items = (data as Array<Partial<Project>>).map((item) => ({
					name: item.name ?? '',
					rootPath: updateWithPathSeparatorStr(item.rootPath ?? ''),
					paths: item.paths ?? [],
					tags: item.tags ?? [],
					enabled: item.enabled ?? true,
				}));
			}
			return undefined;
		} catch (err) {
			return err instanceof Error ? err.message : String(err);
		}
	}

	saveAsync(): Promise<void> {
		const payload = JSON.stringify(this.items, null, '\t');
		const nextWrite = this.writeChain.then(async () => {
			const dir = path.dirname(this.filePath);
			if (dir && dir !== this.filePath) {
				await fsp.mkdir(dir, { recursive: true });
			}
			await fsp.writeFile(this.filePath, payload, 'utf8');
		});
		this.writeChain = nextWrite.catch(() => undefined);
		return nextWrite;
	}

	/** Список включённых избранных проектов. */
	entries(): FavoriteEntry[] {
		return this.items
			.filter((p) => p.enabled)
			.map((p) => ({
				label: p.name,
				description: expandHomePath(p.rootPath),
			}));
	}

	allTags(): string[] {
		const set = new Set<string>();
		for (const p of this.items) {
			p.tags.forEach((t) => set.add(t));
		}
		return [...set].sort();
	}

	byTag(tag: string): FavoriteEntry[] {
		const filtered = this.items.filter(
			(p) => p.enabled && (tag === '' ? p.tags.length === 0 : p.tags.includes(tag))
		);
		return filtered.map((p) => ({
			label: p.name,
			description: expandHomePath(p.rootPath),
		}));
	}

	byTags(activeTags: string[]): FavoriteEntry[] {
		if (activeTags.length === 0) {
			return this.entries();
		}
		const filtered = this.items.filter(
			(p) =>
				p.enabled &&
				(p.tags.some((t) => activeTags.includes(t)) ||
					(activeTags.includes(UNTAGGED_LABEL) && p.tags.length === 0))
		);
		return filtered.map((p) => ({
			label: p.name,
			description: expandHomePath(p.rootPath),
		}));
	}

	private find(name: string): Project | undefined {
		const i = this.findIndex(name);
		return i >= 0 ? this.items[i] : undefined;
	}

	private findIndex(name: string): number {
		const lower = name.toLowerCase();
		return this.items.findIndex((p) => p.name.toLowerCase() === lower);
	}

	push(name: string, rootPath: string): void {
		this.add(name, rootPath);
	}
	pop(name: string): Project | undefined {
		return this.remove(name);
	}
	map(): FavoriteEntry[] {
		return this.entries();
	}
	length(): number {
		return this.count();
	}
	disabled(): Project[] {
		return this.hidden();
	}
	updateRootPath(name: string, nextPath: string): void {
		this.updatePath(name, nextPath);
	}
	exists(name: string): boolean {
		return this.hasName(name);
	}
	getProjectByName(name: string): Project | undefined {
		return this.getByName(name);
	}
	existsWithRootPath(rootPath: string, returnExpandedPath = false): Project | undefined {
		return this.hasPath(rootPath, returnExpandedPath);
	}
	getAvailableTags(): string[] {
		return this.allTags();
	}
	getProjectsByTag(tag: string): FavoriteEntry[] {
		return this.byTag(tag);
	}
	getProjectsByTags(tags: string[]): FavoriteEntry[] {
		return this.byTags(tags);
	}
	editTags(name: string, tags: string[]): void {
		this.setTags(name, tags);
	}
}

// ============================================================================
// 4. Асинхронный локатор проектов (`OneCLocator`, `0` sync_fs)
// ============================================================================

function matchIgnorePattern(pathToMatch: string, pattern: string): boolean {
	const base = path.basename(pathToMatch);
	const escaped = pattern.replaceAll(/[\\^$.+()|[\]{}]/g, String.raw`\$&`);
	const re = new RegExp('^' + escaped.replaceAll('*', '.*').replaceAll('?', '.') + '$', 'i');
	return re.test(base) || re.test(pathToMatch);
}

const CACHE_FILENAME = 'projects_cache_1c.json';

interface CacheShape {
	paths: string[];
	baseFolders: string[];
	ignorePatterns: string[];
}

export class OneCLocator {
	public projectList: string[] = [];
	private alreadyLocated = false;
	private baseFolders: string[] = [];
	private maxDepth = 0;
	private ignoredFolders: string[] = [];
	private useCachedProjects = true;
	private readonly cacheFilePath: string;
	private readonly initPromise: Promise<void>;

	constructor(context: vscode.ExtensionContext) {
		this.cacheFilePath = path.join(context.globalStoragePath, CACHE_FILENAME);
		this.refreshConfig();
		this.initPromise = this.initializeCfg();
	}

	private isFolderIgnored(folderName: string): boolean {
		return this.ignoredFolders.some((f) => matchIgnorePattern(folderName, f));
	}

	private workspaceFolderPaths(): string[] {
		return (vscode.workspace.workspaceFolders ?? [])
			.filter((folder) => folder.uri.scheme === 'file')
			.map((folder) => folder.uri.fsPath);
	}

	private refreshConfig(): void {
		const config = vscode.workspace.getConfiguration('1c-agy-tools');
		const folders = config.get<string[]>('projects.path.baseFolders');
		this.baseFolders = Array.isArray(folders)
			? folders.filter((p): p is string => typeof p === 'string' && p.length > 0)
			: [];
		const patterns = config.get<string[]>('projects.ignorePatterns');
		this.ignoredFolders = Array.isArray(patterns)
			? patterns.filter((p): p is string => typeof p === 'string')
			: [];
		this.maxDepth = config.get<number>('projects.maxDepthRecursion', 0);
		this.useCachedProjects = config.get<boolean>('projects.cacheBetweenSessions', true);
	}

	private async initializeCfg(): Promise<void> {
		if (!this.useCachedProjects) {
			return;
		}
		try {
			const raw = await fsp.readFile(this.cacheFilePath, 'utf8');
			const data = JSON.parse(raw) as CacheShape;
			if (Array.isArray(data.paths) && Array.isArray(data.baseFolders) && Array.isArray(data.ignorePatterns)) {
				this.projectList = data.paths.map((p) => path.normalize(p));
				this.alreadyLocated = true;
			}
		} catch (err) {
			const code = (err as NodeJS.ErrnoException | undefined)?.code;
			if (code !== 'ENOENT') {
				await this.deleteCacheFileAsync();
			}
		}
	}

	private async updateCacheFile(): Promise<void> {
		this.alreadyLocated = true;
		try {
			const dir = path.dirname(this.cacheFilePath);
			await fsp.mkdir(dir, { recursive: true });
			await fsp.writeFile(
				this.cacheFilePath,
				JSON.stringify(
					{
						paths: this.projectList,
						baseFolders: this.baseFolders,
						ignorePatterns: this.ignoredFolders,
					} satisfies CacheShape,
					null,
					'\t'
				),
				'utf8'
			);
		} catch {
			// игнорируем ошибку записи кэша
		}
	}

	public isAlreadyLocated(): boolean {
		return this.alreadyLocated;
	}

	public whenInitialized(): Promise<void> {
		return this.initPromise;
	}

	public async deleteCacheFileAsync(): Promise<void> {
		try {
			await fsp.unlink(this.cacheFilePath);
		} catch {
			// игнорируем отсутствие файла кэша
		}
	}

	public deleteCacheFile(): Promise<void> {
		return this.deleteCacheFileAsync();
	}

	private mergeUniqueProjects(paths: readonly string[]): string[] {
		const byKey = new Map<string, string>();
		for (const raw of paths) {
			const normalized = path.normalize(raw);
			const key = directoryKey(normalized);
			if (!byKey.has(key)) {
				byKey.set(key, normalized);
			}
		}
		return [...byKey.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
	}

	public async locateProjects(): Promise<string[]> {
		await this.initPromise;
		this.refreshConfig();
		let projectsDirList = this.baseFolders.map((p) => expandHomePath(p));
		projectsDirList = await expandWithGlobPatterns(projectsDirList);
		projectsDirList = updateWithPathSeparator(projectsDirList);
		this.baseFolders = projectsDirList.slice();

		const workspaceRoots = updateWithPathSeparator(this.workspaceFolderPaths());
		const allRoots = this.mergeUniquePaths([...projectsDirList, ...workspaceRoots]);

		if (allRoots.length === 0) {
			this.projectList = [];
			return [];
		}

		if (this.alreadyLocated && this.useCachedProjects) {
			if (workspaceRoots.length > 0) {
				const workspaceFound = await scanOneCProjectsAsync(workspaceRoots, {
					maxDepth: this.maxDepth,
					isIgnored: (name) => this.isFolderIgnored(name),
				});
				const merged = this.mergeUniqueProjects([...this.projectList, ...workspaceFound]);
				if (merged.length !== this.projectList.length) {
					this.projectList = merged;
					await this.updateCacheFile();
				}
			}
			return this.projectList;
		}

		const found = await scanOneCProjectsAsync(allRoots, {
			maxDepth: this.maxDepth,
			isIgnored: (name) => this.isFolderIgnored(name),
		});
		this.projectList = this.mergeUniqueProjects(found);
		await this.updateCacheFile();
		return this.projectList;
	}

	private mergeUniquePaths(paths: readonly string[]): string[] {
		const byKey = new Map<string, string>();
		for (const p of paths) {
			const key = directoryKey(p);
			if (!byKey.has(key)) {
				byKey.set(key, p);
			}
		}
		return [...byKey.values()];
	}

	public async removeProjectPath(root: string): Promise<boolean> {
		await this.initPromise;
		if (!root || !root.trim()) {
			return false;
		}
		const target = expandHomePath(root.trim());
		const filtered = this.projectList.filter((p) => !sameOrUnder(p, target));
		if (filtered.length === this.projectList.length) {
			return false;
		}
		this.projectList = filtered;
		if (this.alreadyLocated && this.useCachedProjects) {
			await this.updateCacheFile();
		}
		return true;
	}

	public async restoreProjectPaths(roots: readonly string[]): Promise<boolean> {
		await this.initPromise;
		if (!roots || roots.length === 0) {
			return false;
		}
		const validDirs: string[] = [];
		for (const raw of roots) {
			if (typeof raw !== 'string' || !raw.trim()) {
				continue;
			}
			const expanded = expandHomePath(raw.trim());
			const norm = path.normalize(expanded);
			if (await isExistingDirectory(norm)) {
				validDirs.push(norm);
			}
		}
		if (validDirs.length === 0) {
			return false;
		}
		const merged = this.mergeUniqueProjects([...this.projectList, ...validDirs]);
		const changed =
			merged.length !== this.projectList.length ||
			merged.some((item, idx) => item !== this.projectList[idx]);
		if (!changed) {
			return false;
		}
		this.projectList = merged;
		if (this.alreadyLocated && this.useCachedProjects) {
			await this.updateCacheFile();
		}
		return true;
	}

	public async refreshProjects(_forceRefresh: boolean): Promise<boolean> {
		await this.initPromise;
		this.refreshConfig();
		this.projectList = [];
		await this.deleteCacheFileAsync();
		this.alreadyLocated = false;
		await this.locateProjects();
		return true;
	}
}

// ============================================================================
// 5. Стек недавних проектов, виды, источник проектов окна
// ============================================================================

const STACK_STORAGE_KEY = '1c-agy-tools.projects.recent';
const MAX_STACK_ITEMS = 10;

export class ProjectsStack {
	private recent: string[] = [];

	constructor(
		private readonly read: (key: string) => string | undefined,
		private readonly write: (key: string, value: string) => Thenable<void>
	) {
		const stored = read(STACK_STORAGE_KEY);
		if (stored) {
			try {
				const parsed = JSON.parse(stored);
				this.recent = Array.isArray(parsed) ? parsed : [];
			} catch {
				this.recent = [];
			}
		}
	}

	addRecent(name: string): void {
		const idx = this.recent.indexOf(name);
		if (idx >= 0) {
			this.recent.splice(idx, 1);
		}
		this.recent.unshift(name);
		if (this.recent.length > MAX_STACK_ITEMS) {
			this.recent = this.recent.slice(0, MAX_STACK_ITEMS);
		}
		void this.write(STACK_STORAGE_KEY, JSON.stringify(this.recent));
	}

	remove(name: string): void {
		const idx = this.recent.indexOf(name);
		if (idx >= 0) {
			this.recent.splice(idx, 1);
			void this.write(STACK_STORAGE_KEY, JSON.stringify(this.recent));
		}
	}

	rename(oldName: string, newName: string): void {
		const idx = this.recent.indexOf(oldName);
		if (idx >= 0) {
			this.recent[idx] = newName;
			void this.write(STACK_STORAGE_KEY, JSON.stringify(this.recent));
		}
	}

	size(): number {
		return this.recent.length;
	}

	at(index: number): string {
		return this.recent[index] ?? '';
	}

	push(name: string): void {
		this.addRecent(name);
	}
	pop(name: string): void {
		this.remove(name);
	}
	length(): number {
		return this.size();
	}
	getItem(index: number): string {
		return this.at(index);
	}
}

const KINDS_STATE_KEY = '1c-agy-tools.projects.kinds';

export class ProjectKinds implements vscode.Disposable {
	private readonly known = new Map<string, ProjectKind>();
	private readonly checked = new Set<string>();
	private readonly queue = new Map<string, string>();
	private draining: Promise<void> | undefined;
	private disposed = false;
	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChange = this.changed.event;

	constructor(
		private readonly memento: vscode.Memento | undefined,
		private readonly detect: (root: string) => Promise<ProjectKind | undefined> = detectProjectKind,
		private readonly windowKind: (root: string) => ProjectKind | undefined = (root) => projectByRoot(root)?.kind
	) {
		const saved = memento?.get<Record<string, unknown>>(KINDS_STATE_KEY) ?? {};
		for (const [key, kind] of Object.entries(saved)) {
			if (PROJECT_KINDS.includes(kind as ProjectKind)) {
				this.known.set(key, kind as ProjectKind);
			}
		}
	}

	kindOf(root: string): ProjectKind | undefined {
		const inWindow = this.windowKind(root);
		if (inWindow) {
			return inWindow;
		}
		const key = projectRootKey(root);
		if (!this.checked.has(key) && !this.queue.has(key)) {
			this.queue.set(key, root);
			this.draining ??= this.drain().finally(() => {
				this.draining = undefined;
			});
		}
		return this.known.get(key);
	}

	settled(): Promise<void> {
		return this.draining ?? Promise.resolve();
	}

	dispose(): void {
		this.disposed = true;
		this.queue.clear();
		this.changed.dispose();
	}

	private async drain(): Promise<void> {
		let changed = false;
		for (let next = this.queue.entries().next(); !next.done && !this.disposed; next = this.queue.entries().next()) {
			const [key, root] = next.value;
			this.queue.delete(key);
			this.checked.add(key);
			const kind = await this.detect(root).catch(() => undefined);
			if (kind === this.known.get(key)) {
				continue;
			}
			changed = true;
			if (kind) {
				this.known.set(key, kind);
			} else {
				this.known.delete(key);
			}
		}
		if (changed && !this.disposed) {
			await this.memento?.update(KINDS_STATE_KEY, Object.fromEntries(this.known));
			this.changed.fire();
		}
	}
}

export interface WorkspaceProjectsSource {
	snapshotNow(): WorkspaceProjectsSnapshot;
	listProjects(): Promise<WorkspaceProject[]>;
	listCandidates(): Promise<ProjectCandidate[]>;
	selectedRoot(): string | undefined;
	selectProject(root: string): Promise<boolean>;
	createProjectFile(dir: string, options?: CreateProjectFileOptions): Promise<string>;
	refresh(): Promise<void>;
	folders(): WorkspaceFolderRef[];
	readonly onDidChangeProjects: vscode.Event<void>;
	readonly onDidChangeCurrentProject: vscode.Event<CurrentProjectChange>;
}

function windowFolders(): WorkspaceFolderRef[] {
	return (vscode.workspace.workspaceFolders ?? [])
		.filter((folder) => folder.uri.scheme === 'file')
		.map((folder) => ({ name: folder.name, root: folder.uri.fsPath }));
}

export function workspaceProjectsSource(): WorkspaceProjectsSource {
	return {
		snapshotNow: projectsSnapshot,
		listProjects,
		listCandidates,
		selectedRoot: () => outsideProject(currentRoot),
		selectProject,
		createProjectFile,
		refresh: refreshProjects,
		folders: windowFolders,
		onDidChangeProjects,
		onDidChangeCurrentProject,
	};
}

export function instanceProjectsSource(
	instance: WorkspaceProjects,
	folders: () => readonly WorkspaceFolderRef[]
): WorkspaceProjectsSource {
	return {
		snapshotNow: () => instance.snapshotNow(),
		listProjects: () => instance.listProjects(),
		listCandidates: () => instance.listCandidates(),
		selectedRoot: () => outsideProject(() => instance.currentRoot()),
		selectProject: (root) => instance.selectProject(root),
		createProjectFile: (dir, options) => instance.createProjectFile(dir, options),
		refresh: async () => {
			await instance.refresh();
		},
		folders: () => [...folders()],
		onDidChangeProjects: instance.onDidChangeProjects,
		onDidChangeCurrentProject: instance.onDidChangeCurrentProject,
	};
}

// ============================================================================
// 6. Декорации, строка состояния, описание вида и подписи проектов
// ============================================================================

let currentProjectPath: string | undefined;
let decorationEmitter: vscode.EventEmitter<vscode.Uri | vscode.Uri[]> | undefined;

export function setCurrentProjectPath(rootPath: string | undefined): void {
	const prev = currentProjectPath;
	currentProjectPath = rootPath ? path.normalize(rootPath) : undefined;
	if (prev !== currentProjectPath && decorationEmitter) {
		const uris: vscode.Uri[] = [];
		if (prev) {
			uris.push(vscode.Uri.from({ scheme: VIEW_SCHEME, path: prev }));
		}
		if (currentProjectPath) {
			uris.push(vscode.Uri.from({ scheme: VIEW_SCHEME, path: currentProjectPath }));
		}
		decorationEmitter.fire(uris.length > 0 ? uris : []);
	}
}

export class ProjectsDecoration implements vscode.FileDecorationProvider {
	constructor(public readonly onDidChangeFileDecorations: vscode.Event<vscode.Uri | vscode.Uri[]>) {}

	provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
		if (uri.scheme !== VIEW_SCHEME || !currentProjectPath) {
			return undefined;
		}
		const uriPath = path.normalize(uri.fsPath ?? uri.path);
		if (uriPath.toLowerCase() !== currentProjectPath.toLowerCase()) {
			return undefined;
		}
		return {
			badge: '✔',
			tooltip: 'Текущий проект',
			color: new vscode.ThemeColor('agyTools.projects.currentProjectHighlightForeground'),
		};
	}
}

export function registerProjectsDecoration(context: vscode.ExtensionContext): void {
	decorationEmitter = new vscode.EventEmitter<vscode.Uri | vscode.Uri[]>();
	const provider = new ProjectsDecoration(decorationEmitter.event);
	context.subscriptions.push(decorationEmitter, vscode.window.registerFileDecorationProvider(provider));
}

let statusItem: vscode.StatusBarItem | undefined;

export function currentProjectStatus(
	project: WorkspaceProject,
	favorites: Pick<ProjectStorage, 'existsWithRootPath'>,
	all?: readonly WorkspaceProject[]
): { text: string; tooltip: string } {
	const name = favorites.existsWithRootPath(project.root, true)?.name ?? projectDisplayName(project, all);
	return { text: `$(folder) ${name}`, tooltip: project.root };
}

export function showStatusBar(
	storage: ProjectStorage,
	locator: OneCLocator,
	projectName?: string
): void {
	const root = outsideProject(currentRoot);
	const project = root === undefined ? undefined : projectByRoot(root);
	// eslint-disable-next-line no-restricted-syntax -- окно без проекта 1С: строка показывает открытую папку
	const ws = vscode.workspace.workspaceFile ?? vscode.workspace.workspaceFolders?.[0]?.uri;
	const currentPath = project?.root ?? ws?.fsPath;
	setCurrentProjectPath(root ?? currentPath);

	const config = vscode.workspace.getConfiguration('1c-agy-tools');
	const show = config.get<boolean>('projects.showProjectNameInStatusBar', true);
	if (!show || !currentPath) {
		statusItem?.hide();
		return;
	}

	if (!statusItem) {
		statusItem = vscode.window.createStatusBarItem('1c-agy-tools.projects.statusBar', vscode.StatusBarAlignment.Left);
		statusItem.name = '1С: Проекты';
	}

	const openInNew = config.get<boolean>('projects.openInNewWindowWhenClickingInStatusBar', false);
	statusItem.command = openInNew ? '1c-agy-tools.projects.listNewWindow' : '1c-agy-tools.projects.listOpen';

	if (project) {
		const status = currentProjectStatus(project, storage);
		statusItem.text = status.text;
		statusItem.tooltip = status.tooltip;
		statusItem.show();
		return;
	}

	statusItem.tooltip = currentPath;

	if (projectName) {
		statusItem.text = `$(folder) ${projectName}`;
		statusItem.show();
		return;
	}

	const fromStorage = storage.existsWithRootPath(currentPath, true);
	if (fromStorage) {
		statusItem.text = `$(folder) ${fromStorage.name}`;
		statusItem.show();
		return;
	}

	const norm = currentPath.toLowerCase();
	const fromLocator = locator.projectList.find((p) => p.toLowerCase() === norm);
	if (fromLocator) {
		statusItem.text = `$(folder) ${path.basename(fromLocator) || fromLocator}`;
		statusItem.show();
		return;
	}

	statusItem.text = `$(folder) ${path.basename(currentPath) || currentPath}`;
	statusItem.show();
}

const SEPARATOR = ' · ';

export function isCurrentProject(project: WorkspaceProject, selectedRoot: string | undefined): boolean {
	return selectedRoot !== undefined && sameProjectRoot(project.root, selectedRoot);
}

function relativeLocation(from: string, to: string): string {
	return path.relative(from, to).split(path.sep).join('/');
}

export function folderRootProjectsFirst<T extends WorkspaceProject>(projects: readonly T[]): T[] {
	return [...projects.filter(isFolderRootProject), ...projects.filter((project) => !isFolderRootProject(project))];
}

export function nestedProjectLocation(project: WorkspaceProject): string | undefined {
	return project.subProject || isFolderRootProject(project)
		? undefined
		: relativeLocation(path.dirname(project.folder), path.dirname(project.root));
}

export function configurationParts(configuration: SourceRoot | undefined): string[] {
	if (!configuration) {
		return [];
	}
	const version = configuration.version?.trim() ?? '';
	return [SOURCE_FORMAT_LABELS[configuration.format], configuration.name, version].filter((part) => part.length > 0);
}

function projectKindParts(project: WorkspaceProject): string[] {
	if (project.configuration) {
		return configurationParts(project.configuration);
	}
	return project.kind ? [PROJECT_KIND_LABELS[project.kind]] : [];
}

export interface ProjectDescriptionDetails {
	location?: string;
	profile?: string;
	environment?: string;
	runtimeVersion?: string;
	linkedInfobase?: string;
}

export function projectDescription(
	project: WorkspaceProject,
	current: boolean,
	details: ProjectDescriptionDetails = {}
): string {
	const runtimeVersion = details.runtimeVersion?.trim() || project.runtimeVersion?.trim() || '';
	const linkedInfobase = details.linkedInfobase?.trim() || '';
	return [
		...(current ? ['текущий'] : []),
		...(details.location ? [details.location] : []),
		...projectKindParts(project),
		...(runtimeVersion ? [`платформа ${runtimeVersion}`] : []),
		...(details.profile ? [`профиль: ${details.profile}`] : []),
		...(details.environment ? [`окружение: ${details.environment}`] : []),
		...(linkedInfobase ? [`🔗 ${linkedInfobase}`] : []),
	].join(SEPARATOR);
}

export function projectTooltip(project: WorkspaceProject, details: { linkedInfobase?: string } = {}): string {
	const lines = [project.root];
	if (project.configuration) {
		lines.push(`Формат: ${SOURCE_FORMAT_LABELS[project.configuration.format]}`);
		if (project.configuration.name) {
			lines.push(`Конфигурация: ${project.configuration.name}`);
		}
		if (project.configuration.version?.trim()) {
			lines.push(`Версия: ${project.configuration.version.trim()}`);
		}
	} else if (project.kind) {
		lines.push(`Вид: ${PROJECT_KIND_LABELS[project.kind]}`);
	}
	if (project.runtimeVersion?.trim()) {
		lines.push(`Платформа (EDT): ${project.runtimeVersion.trim()}`);
	}
	if (project.baseProject?.trim()) {
		lines.push(`Базовый проект: ${project.baseProject.trim()}`);
	}
	if (details.linkedInfobase?.trim()) {
		lines.push(`Привязанная ИБ: ${details.linkedInfobase.trim()}`);
	}
	return lines.join('\n');
}

export function matchBaseProject(
	projects: readonly WorkspaceProject[],
	extension: WorkspaceProject
): WorkspaceProject | undefined {
	const baseName = extension.baseProject?.trim();
	if (!baseName) {
		return undefined;
	}
	const candidates = projects.filter((candidate) => !sameProjectRoot(candidate.root, extension.root));
	const primary = candidates.filter((candidate) => !candidate.baseProject && !candidate.configuration?.isExtension);
	const ordered = [...primary, ...candidates.filter((candidate) => !primary.includes(candidate))];

	const identifiers = (project: WorkspaceProject): string[] =>
		[
			project.edtProjectName,
			project.configuration?.name,
			path.basename(project.root),
			project.name,
		]
			.map((value) => value?.trim() ?? '')
			.filter((value) => value.length > 0);

	const exact = ordered.find((candidate) => identifiers(candidate).includes(baseName));
	if (exact) {
		return exact;
	}
	const baseLower = baseName.toLowerCase();
	return ordered.find((candidate) => identifiers(candidate).some((id) => id.toLowerCase() === baseLower));
}

export function candidateName(candidate: ProjectCandidate): string {
	return candidate.displayName ?? candidate.name;
}

function candidateConfigurationLocation(candidate: ProjectCandidate): string | undefined {
	return candidate.kind === 'folder' && !sameProjectRoot(projectTargetDir(candidate.configuration), candidate.root)
		? relativeLocation(candidate.root, candidate.configuration.dir)
		: undefined;
}

export function candidateDescription(candidate: ProjectCandidate): string {
	const location = candidateConfigurationLocation(candidate);
	return [
		...(candidate.kind === 'extraConfiguration' ? ['вторая конфигурация'] : []),
		...(location ? [location] : []),
		...configurationParts(candidate.configuration),
	].join(SEPARATOR);
}

export function candidateTooltip(candidate: ProjectCandidate): string {
	const lines = [candidate.root];
	if (!sameProjectRoot(candidate.configuration.dir, candidate.root)) {
		lines.push(`Конфигурация: ${candidate.configuration.dir}`);
	}
	return lines.join('\n');
}

export function findCurrentProject(
	projects: readonly WorkspaceProject[],
	selectedRoot: string | undefined
): WorkspaceProject | undefined {
	return projects.find((project) => isCurrentProject(project, selectedRoot));
}

export function multipleProjectsCurrentName(
	projects: readonly WorkspaceProject[],
	selectedRoot: string | undefined
): string | undefined {
	if (projects.length <= 1) {
		return undefined;
	}
	const project = findCurrentProject(projects, selectedRoot);
	return project ? projectDisplayName(project, projects) : undefined;
}

export function bindProjectDescription(
	treeView: Pick<vscode.TreeView<unknown>, 'description'>,
	source: WorkspaceProjectsSource = workspaceProjectsSource()
): vscode.Disposable {
	const update = (): void => {
		treeView.description = multipleProjectsCurrentName(source.snapshotNow().projects, source.selectedRoot());
	};
	update();
	return vscode.Disposable.from(source.onDidChangeProjects(update), source.onDidChangeCurrentProject(update));
}

// ============================================================================
// 7. Инициализация, список проектов, аргументы и сравнение
// ============================================================================

export interface ProjectListEntry {
	root: string;
	name: string;
	parent?: string;
	subProject: boolean;
	kind?: ProjectKind;
	format?: SourceFormat;
	configuration?: string;
	current: boolean;
	profile?: string;
	environment?: string;
}

export interface ProjectCandidateEntry {
	root: string;
	name: string;
	parent?: string;
	kind: ProjectCandidateKind;
}

export interface ProjectListData {
	current?: string;
	projects: ProjectListEntry[];
	candidates: ProjectCandidateEntry[];
}

export interface ProjectSelectionData {
	current?: string;
	projects: string[];
}

export interface ProjectCommandResult<T> extends StructuredCommandResult {
	data: T;
}

export function buildProjectList(
	snapshot: WorkspaceProjectsSnapshot,
	selectedRoot: string | undefined,
	launchOf: (root: string) => ProjectLaunch = readProjectLaunch
): ProjectListData {
	const projects = snapshot.projects.map((project): ProjectListEntry => {
		const entry: ProjectListEntry = {
			root: project.root,
			name: projectDisplayName(project, snapshot.projects),
			subProject: project.subProject,
			current: isCurrentProject(project, selectedRoot),
		};
		if (project.parent !== undefined) {
			entry.parent = project.parent;
		}
		if (project.kind) {
			entry.kind = project.kind;
		}
		if (project.configuration) {
			entry.format = project.configuration.format;
			if (project.configuration.name) {
				entry.configuration = project.configuration.name;
			}
		}
		const { profile, environment } = launchOf(project.root);
		if (profile) {
			entry.profile = profile;
		}
		if (environment) {
			entry.environment = environment;
		}
		return entry;
	});
	const candidates = snapshot.candidates.map((candidate): ProjectCandidateEntry => {
		const entry: ProjectCandidateEntry = {
			root: candidate.root,
			name: candidateName(candidate),
			kind: candidate.kind,
		};
		if (candidate.parent !== undefined) {
			entry.parent = candidate.parent;
		}
		return entry;
	});
	return { current: selectedRoot, projects, candidates };
}

function success<T>(data: T): ProjectCommandResult<T> {
	return { success: true, exitCode: 0, stdout: '', stderr: '', data };
}

export function failure<T>(message: string, data: T): ProjectCommandResult<T> {
	return { success: false, exitCode: 1, stdout: '', stderr: message, data };
}

export async function listProjectsResult(
	source: WorkspaceProjectsSource,
	launchOf?: (root: string) => ProjectLaunch
): Promise<ProjectCommandResult<ProjectListData>> {
	await Promise.all([source.listProjects(), source.listCandidates()]);
	return success(buildProjectList(source.snapshotNow(), source.selectedRoot(), launchOf));
}

function projectsText(projects: readonly WorkspaceProject[]): string {
	if (projects.length === 0) {
		return 'В рабочей области нет проектов.';
	}
	return `Проекты рабочей области:\n${projects
		.map((project) => `${projectDisplayName(project, projects)}: ${project.root}`)
		.join('\n')}`;
}

export async function selectionFailure(
	message: string,
	source: WorkspaceProjectsSource
): Promise<ProjectCommandResult<ProjectSelectionData>> {
	const projects = await source.listProjects();
	return failure(`${message} ${projectsText(projects)}`, {
		current: source.selectedRoot(),
		projects: projects.map((project) => project.root),
	});
}

export async function selectProjectByRoot(
	source: WorkspaceProjectsSource,
	root: string
): Promise<ProjectCommandResult<ProjectSelectionData>> {
	if (!(await source.selectProject(root))) {
		return selectionFailure(`Проект не найден: ${root}.`, source);
	}
	const projects = await source.listProjects();
	return success({ current: source.selectedRoot(), projects: projects.map((project) => project.root) });
}

export interface InitializeChoice {
	dir: string;
	label: string;
	description?: string;
	detail: string;
}

export interface InitializeProjectUi {
	pickDirectory(choices: readonly InitializeChoice[]): Promise<string | undefined>;
	openProjectFile(file: string): Promise<void>;
	noFolder(): void;
}

export interface ProjectInitializationData {
	root?: string;
	current?: string;
}

export async function initializeChoices(
	folders: readonly WorkspaceFolderRef[],
	candidates: readonly ProjectCandidate[]
): Promise<InitializeChoice[]> {
	const choices: InitializeChoice[] = [];
	const seen = new Set<string>();
	for (const folder of folders) {
		const dir = normalizeProjectRoot(folder.root);
		const key = projectRootKey(dir);
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		const candidate = candidates.find((item) => projectRootKey(item.root) === key);
		const alreadyProject = await hasAgyProjectMarkers(dir);
		choices.push({
			dir,
			label: folder.name,
			description: alreadyProject ? 'уже проект' : candidate ? candidateDescription(candidate) : undefined,
			detail: dir,
		});
	}
	for (const candidate of candidates) {
		const key = projectRootKey(candidate.root);
		if (!seen.has(key)) {
			seen.add(key);
			choices.push({
				dir: candidate.root,
				label: candidateName(candidate),
				description: candidateDescription(candidate),
				detail: candidate.root,
			});
		}
	}
	return choices;
}

export async function initializeProject(
	source: WorkspaceProjectsSource,
	target: string | undefined,
	ui: InitializeProjectUi
): Promise<string | undefined> {
	let dir = target;
	if (dir === undefined) {
		const choices = await initializeChoices(source.folders(), await source.listCandidates());
		if (choices.length === 0) {
			ui.noFolder();
			return undefined;
		}
		dir = choices.length === 1 ? choices[0].dir : await ui.pickDirectory(choices);
		if (dir === undefined) {
			return undefined;
		}
	}
	let root: string;
	try {
		root = await source.createProjectFile(dir);
	} catch (error) {
		if (!(error instanceof ProjectFileExistsError)) {
			throw error;
		}
		root = await source.createProjectFile(dir, { overwrite: true });
	}
	const file = path.join(normalizeProjectRoot(dir), AGT_INFOBASE_LINKS_REL_PATH);
	log.info(`создан ${file}`);
	await ui.openProjectFile(file);
	return root;
}

const INITIALIZE_TITLE = 'Инициализировать проект';

const interactiveUi: InitializeProjectUi = {
	async pickDirectory(choices) {
		const picked = await vscode.window.showQuickPick(
			choices.map((choice) => ({
				label: choice.label,
				description: choice.description,
				detail: choice.detail,
				dir: choice.dir,
			})),
			{
				title: INITIALIZE_TITLE,
				placeHolder: 'Каталог, в котором создать .agt/infobase-links.json',
				matchOnDetail: true,
			}
		);
		return picked?.dir;
	},
	async openProjectFile(file) {
		const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
		await vscode.window.showTextDocument(document);
	},
	noFolder() {
		void vscode.window.showInformationMessage('Откройте папку, в которой создать проект.');
	},
};

export async function initializeProjectInteractive(
	source: WorkspaceProjectsSource,
	target?: string
): Promise<string | undefined> {
	try {
		return await initializeProject(source, target, interactiveUi);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		log.error(`не удалось создать .agt/infobase-links.json: ${message}`);
		void vscode.window.showErrorMessage(`Не удалось создать файл проекта: ${message}`);
		return undefined;
	}
}

export async function initializeProjectResult(
	source: WorkspaceProjectsSource,
	target: string | undefined
): Promise<ProjectCommandResult<ProjectInitializationData>> {
	let dir = target;
	if (dir === undefined) {
		const choices = await initializeChoices(source.folders(), await source.listCandidates());
		if (choices.length !== 1) {
			const message =
				choices.length === 0
					? 'В рабочей области нет папки, в которой создать проект.'
					: `Передайте каталог проекта в параметре root. Варианты:\n${choices.map((choice) => choice.dir).join('\n')}`;
			return failure(message, { current: source.selectedRoot() });
		}
		dir = choices[0].dir;
	}
	try {
		const root = await source.createProjectFile(dir);
		log.info(`создан ${path.join(normalizeProjectRoot(dir), AGT_INFOBASE_LINKS_REL_PATH)}`);
		return { success: true, exitCode: 0, stdout: '', stderr: '', data: { root, current: source.selectedRoot() } };
	} catch (error) {
		const message =
			error instanceof ProjectFileExistsError
				? `Файл проекта уже есть: ${error.file}`
				: `Не удалось создать файл проекта: ${error instanceof Error ? error.message : String(error)}`;
		return failure(message, { current: source.selectedRoot() });
	}
}

export type WorkspaceProjectsNode =
	| { readonly kind: 'project'; readonly project: WorkspaceProject }
	| { readonly kind: 'extraConfiguration'; readonly candidate: ProjectCandidate }
	| { readonly kind: 'candidates' }
	| { readonly kind: 'candidate'; readonly candidate: ProjectCandidate };

const WORKSPACE_PROJECT_NODE_KINDS = new Set<string>(['project', 'extraConfiguration', 'candidates', 'candidate']);

export function isWorkspaceProjectsNode(value: unknown): value is WorkspaceProjectsNode {
	return (
		typeof value === 'object' &&
		value !== null &&
		WORKSPACE_PROJECT_NODE_KINDS.has(String((value as { kind?: unknown }).kind))
	);
}

export function nodeRoot(node: WorkspaceProjectsNode): string | undefined {
	switch (node.kind) {
		case 'project':
			return node.project.root;
		case 'extraConfiguration':
		case 'candidate':
			return node.candidate.root;
		default:
			return undefined;
	}
}

export function rootArgument(arg: unknown): string | undefined {
	if (typeof arg === 'string') {
		return arg.trim() || undefined;
	}
	if (arg instanceof vscode.Uri) {
		return arg.scheme === 'file' ? arg.fsPath : undefined;
	}
	if (isWorkspaceProjectsNode(arg)) {
		return nodeRoot(arg);
	}
	if (isPlainObject(arg)) {
		const root = arg.root;
		return typeof root === 'string' && root.trim() !== '' ? root.trim() : undefined;
	}
	return undefined;
}

export function wantsResult(args: readonly unknown[]): boolean {
	return (
		isExecutionOptions(args[0]) ||
		args.some((arg) => typeof arg === 'object' && arg !== null && (arg as { wait?: unknown }).wait === true)
	);
}

export function projectPathOption(args: readonly unknown[]): string | undefined {
	for (const arg of args) {
		const value = typeof arg === 'object' && arg !== null ? (arg as { projectPath?: unknown }).projectPath : undefined;
		if (typeof value === 'string' && value.trim() !== '') {
			return value.trim();
		}
	}
	return undefined;
}

export async function initializeProjectCommand(
	source: WorkspaceProjectsSource,
	arg?: unknown,
	opts?: unknown
): Promise<ProjectCommandResult<ProjectInitializationData> | undefined> {
	const args = [arg, opts];
	if (wantsResult(args)) {
		return initializeProjectResult(source, rootArgument(arg) ?? projectPathOption(args) ?? projectOverride());
	}
	await initializeProjectInteractive(source, rootArgument(arg));
	return undefined;
}

export interface CompareProjectTarget {
	readonly root: string;
	readonly label?: string;
}

export function resolveCompareTargetsFromSelection(items: readonly unknown[]): CompareProjectTarget[] {
	const targets: CompareProjectTarget[] = [];
	const seen = new Set<string>();
	for (const item of items) {
		const root = rootArgument(item);
		if (!root) {
			continue;
		}
		const key = projectRootKey(root);
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		let label: string | undefined;
		if (isWorkspaceProjectsNode(item)) {
			if (item.kind === 'project') {
				label = item.project.configuration?.name || item.project.name;
			} else if (item.kind === 'extraConfiguration' || item.kind === 'candidate') {
				label = item.candidate.configuration.name || item.candidate.name;
			}
		} else if (isPlainObject(item) && typeof item.label === 'string' && item.label.trim() !== '') {
			label = item.label.trim();
		}
		targets.push({ root, ...(label ? { label } : {}) });
	}
	return targets;
}

export function buildCompareOpenArgs(
	targets: readonly CompareProjectTarget[],
	isInWindow?: (root: string) => boolean
): CompareOpenArgs | undefined {
	if (targets.length === 0 || targets.length > 3) {
		return undefined;
	}
	const toSource = (target: CompareProjectTarget): CompareOpenSourceArg => {
		const inWindow = isInWindow ? isInWindow(target.root) !== false : true;
		return {
			kind: inWindow ? 'workspaceProject' : 'fileSystem',
			target: target.root,
			label: target.label?.trim() || path.basename(target.root),
		};
	};
	return {
		mode: targets.length === 3 ? 'threeWay' : 'twoWay',
		main: toSource(targets[0]),
		...(targets[1] ? { other: toSource(targets[1]) } : {}),
		...(targets[2] ? { ancestor: toSource(targets[2]) } : {}),
	};
}

export function shouldOpenInNewWindow(forceNew: boolean, source: InvocationSource): boolean {
	if (!forceNew) {
		return false;
	}
	if (vscode.workspace.workspaceFolders?.length || vscode.window.activeTextEditor) {
		return true;
	}
	const cfg = vscode.workspace.getConfiguration('1c-agy-tools');
	const mode = cfg.get<string>('projects.openInCurrentWindowIfEmpty', 'always');
	if (mode === 'always') {
		return false;
	}
	if (mode === 'never') {
		return true;
	}
	if (mode === 'onlyUsingCommandPalette') {
		return source !== InvocationSource.Palette;
	}
	if (mode === 'onlyUsingSideBar') {
		return source !== InvocationSource.SideBar;
	}
	return true;
}

async function needsSwitchConfirm(source: InvocationSource): Promise<boolean> {
	if (!vscode.workspace.workspaceFolders?.length || !vscode.window.activeTextEditor) {
		return false;
	}
	const cfg = vscode.workspace.getConfiguration('1c-agy-tools');
	const mode = cfg.get<string>('projects.confirmSwitchOnActiveWindow', 'never');
	if (mode === 'never') {
		return false;
	}
	if (mode === 'onlyUsingCommandPalette') {
		return source === InvocationSource.Palette;
	}
	if (mode === 'onlyUsingSideBar') {
		return source === InvocationSource.SideBar;
	}
	return mode === 'always';
}

export async function canSwitchOnActiveWindow(source: InvocationSource): Promise<boolean> {
	if (!(await needsSwitchConfirm(source))) {
		return true;
	}
	const ch = await vscode.window.showWarningMessage(
		'Открыть проект в активном окне?',
		{ modal: true },
		{ title: 'Открыть' }
	);
	return ch?.title === 'Открыть';
}
