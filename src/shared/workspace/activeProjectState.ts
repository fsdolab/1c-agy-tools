/**
 * Состояние активного проекта, контекст `AsyncLocalStorage`, `WorkspaceProjects`
 * и типизированные Memento-хранилища проекта и окна.
 *
 * @module workspace/activeProjectState
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { statSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { outsideLaunchSelection } from '../runtime/executionContracts';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../projectStateDir';
import { logger } from '../runtime/structuredLogger';
import {
	forgetSubProjectDecision,
	invalidateProjectLayoutsAffectedBy,
	invalidateProjectLayoutsContaining,
	isExcludedFromLayout,
	sameOrUnder,
	stopsLayoutWalk,
} from './layoutScanner';
import {
	createImmediateProject,
	deepestProject,
	detectWorkspaceProjects,
	distinctName,
	hasProjectMarkerSync,
	normalizeProjectRoot,
	projectRootKey,
	resolveCurrentRoot,
	rootProjectsOf,
	sameProjectRoot,
	scanRootsOf,
	snapshotSignature,
	uniqueCandidates,
	withDisplayNames,
	writeProjectFile,
	type CreateProjectFileOptions,
	type CurrentProjectChange,
	type ProjectCandidate,
	type ProjectScanRoot,
	type WorkspaceFolderRef,
	type WorkspaceProject,
	type WorkspaceProjectsSnapshot,
} from './projectDiscovery';

const log = logger.scope('projects');

/** Ключ выбранного проекта в workspaceState: абсолютный корень. */
export const CURRENT_PROJECT_KEY = '1c-agy-tools.currentProject';

/** Настройка проекта по умолчанию. */
export const DEFAULT_PROJECT_SETTING = '1c-agy-tools.project.default';

/** Ключ контекста: в окне есть хотя бы один проект. */
export const IS_1C_PROJECT_CONTEXT = '1c-agy-tools.is1CProject';

/** Ключ контекста: проектов вместе с подпроектами больше одного. */
export const MULTIPLE_PROJECTS_CONTEXT = '1c-agy-tools.project.multiple';

/** Ключ контекста: в окне есть не проекты. */
export const HAS_CANDIDATES_CONTEXT = '1c-agy-tools.project.hasCandidates';

/** Ключ контекста: первое полное обнаружение проектов ещё не закончено. */
export const DETECTING_CONTEXT = '1c-agy-tools.project.detecting';

/** Ключ контекста: вид текущего проекта, пусто, пока он не известен. */
export const PROJECT_KIND_CONTEXT = '1c-agy-tools.project.kind';

/** Начало ключей состояния проекта. */
export const PROJECT_STATE_PREFIX = '1c-agy-tools.project:';

/** Начало ключей состояния окна без проекта. */
export const WINDOW_STATE_PREFIX = '1c-agy-tools.window:';

/** Выбранное окружение запуска. */
export const ACTIVE_ENVIRONMENT_STATE = 'activeEnvironment';

/** Выбор расширений. */
export const EXTENSION_SELECTION_STATE = 'extensions.selection';

/** Выбор тестовых расширений. */
export const TEST_EXTENSION_SELECTION_STATE = 'extensions.selection.tests';

/** Раскрытые источники дерева метаданных. */
export const METADATA_EXPANDED_SOURCES_STATE = 'metadata.expandedSources';

/** Раскрытые группы панели служебных файлов. */
export const SERVICE_FILES_EXPANDED_GROUPS_STATE = 'serviceFiles.expandedGroups';

/** Выбор публикации автономного сервера. */
export const SERVER_PUBLICATION_STATE = 'server.publicationSelection';

const REFRESH_DELAY_MS = 200;
const OWN_PROJECT_FILE_EVENT_MS = 5000;

export interface ProjectLayoutChangeHint {
	projects: boolean;
}

const projectStorage = new AsyncLocalStorage<string>();

/** Выполняет fn с корнем вызова без изменения пользовательского выбора. */
export function runWithProject<T>(root: string | undefined, fn: () => T): T {
	return root === undefined ? fn() : projectStorage.run(normalizeProjectRoot(root), fn);
}

/** Корень вызова из {@link runWithProject}. */
export function projectOverride(): string | undefined {
	return projectStorage.getStore();
}

/** Выполняет fn без корня вызова и без локального переопределения запуска. */
export function outsideProject<T>(fn: () => T): T {
	return projectStorage.exit(() => outsideLaunchSelection(fn));
}

export interface WorkspaceProjectsOptions {
	folders: () => readonly WorkspaceFolderRef[];
	memento?: vscode.Memento;
	defaultSetting?: () => string | undefined;
	setContext?: (key: string, value: boolean | string) => void;
	notifyLayout?: (change: ProjectLayoutChangeHint) => void;
}

export type WorkspaceProjectsBindings = Pick<WorkspaceProjectsOptions, 'memento' | 'setContext' | 'notifyLayout'>;

/**
 * Проекты окна и текущий проект.
 */
export class WorkspaceProjects implements vscode.Disposable {
	private readonly projectsChanged = new vscode.EventEmitter<void>();
	private readonly currentChanged = new vscode.EventEmitter<CurrentProjectChange>();
	readonly onDidChangeProjects = this.projectsChanged.event;
	readonly onDidChangeCurrentProject = this.currentChanged.event;

	private bindings: WorkspaceProjectsBindings;
	private snapshot: WorkspaceProjectsSnapshot | undefined;
	private generation = 0;
	private detectedGeneration = -1;
	private detection: { generation: number; promise: Promise<WorkspaceProjectsSnapshot> } | undefined;
	private detected = false;
	private selection: string | undefined;
	private current: string | undefined;
	private timer: NodeJS.Timeout | undefined;
	private forceProjectsEvent = false;
	private readonly ownProjectFiles = new Map<string, { pending: number; until: number }>();

	constructor(private readonly options: WorkspaceProjectsOptions) {
		this.bindings = { ...options };
		this.current = this.resolve();
	}

	attach(bindings: WorkspaceProjectsBindings): void {
		this.bindings = { ...this.bindings, ...bindings };
		this.publishContext();
		this.updateCurrent();
	}

	snapshotNow(): WorkspaceProjectsSnapshot {
		this.snapshot ??= { projects: rootProjectsOf(this.options.folders()), candidates: [], complete: false };
		return this.snapshot;
	}

	async listProjects(): Promise<WorkspaceProject[]> {
		return (await this.detect()).projects;
	}

	async listCandidates(): Promise<ProjectCandidate[]> {
		return (await this.detect()).candidates;
	}

	hasProjects(): boolean {
		return this.snapshotNow().projects.length > 0;
	}

	currentRoot(): string | undefined {
		const override = projectOverride();
		return override === undefined ? this.current : this.canonical(override);
	}

	currentProject(): WorkspaceProject | undefined {
		const root = this.currentRoot();
		return root === undefined ? undefined : this.projectByRoot(root);
	}

	projectByRoot(root: string): WorkspaceProject | undefined {
		const key = projectRootKey(root);
		return this.snapshotNow().projects.find((project) => projectRootKey(project.root) === key);
	}

	folderOf(target: string): WorkspaceFolderRef | undefined {
		return deepestProject(this.options.folders(), target);
	}

	projectOf(target: vscode.Uri | string): string | undefined {
		const file = typeof target === 'string' ? target : target.scheme === 'file' ? target.fsPath : undefined;
		return file === undefined ? undefined : deepestProject(this.snapshotNow().projects, file)?.root;
	}

	scanRoots(): ProjectScanRoot[] {
		return scanRootsOf(this.snapshotNow(), this.options.folders(), this.current);
	}

	async selectProject(root: string): Promise<boolean> {
		const project =
			this.projectByRoot(root) ?? (await this.listProjects()).find((item) => sameProjectRoot(item.root, root));
		if (!project) {
			return false;
		}
		this.selection = project.root;
		await this.bindings.memento?.update(CURRENT_PROJECT_KEY, project.root);
		this.updateCurrent();
		return true;
	}

	async createProjectFile(dir: string, options: CreateProjectFileOptions = {}): Promise<string> {
		const root = normalizeProjectRoot(dir);
		const key = projectRootKey(root);
		const own = this.ownProjectFiles.get(key) ?? { pending: 0, until: 0 };
		own.pending += 1;
		this.ownProjectFiles.set(key, own);
		try {
			await writeProjectFile(root, options.overwrite);
		} catch (error) {
			own.pending -= 1;
			this.forgetOwnProjectFile(key, own);
			throw error;
		}
		try {
			forgetSubProjectDecision(root);
			invalidateProjectLayoutsContaining(root);
			await this.refresh();
			const project = this.projectByRoot(root);
			if (project && options.select !== false) {
				await this.selectProject(project.root);
			}
			return project?.root ?? root;
		} finally {
			own.pending -= 1;
			own.until = Date.now() + OWN_PROJECT_FILE_EVENT_MS;
		}
	}

	refresh(): Promise<WorkspaceProjectsSnapshot> {
		this.cancelScheduled();
		this.generation += 1;
		return this.detect();
	}

	scheduleRefresh(): void {
		this.generation += 1;
		this.cancelScheduled();
		this.timer = outsideProject(() =>
			setTimeout(() => {
				this.timer = undefined;
				void this.detect();
			}, REFRESH_DELAY_MS)
		);
	}

	cancelScheduled(): void {
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
	}

	foldersChanged(): Promise<WorkspaceProjectsSnapshot> {
		this.cancelScheduled();
		this.generation += 1;
		this.apply(this.partialSnapshot());
		return this.detect();
	}

	projectFileChanged(file: string, created: boolean): boolean {
		const normalized = file.replace(/\\/g, '/');
		const dir = normalizeProjectRoot(
			normalized.endsWith(`/${AGT_INFOBASE_LINKS_REL_PATH.replace(/\\/g, '/')}`)
				? path.dirname(path.dirname(file))
				: path.dirname(file)
		);
		if (!created) {
			const key = projectRootKey(dir);
			const own = this.ownProjectFiles.get(key);
			if (own) {
				own.until = 0;
				this.forgetOwnProjectFile(key, own);
			}
		} else if (this.isOwnProjectFile(dir)) {
			return false;
		}
		if (!this.reachable(dir)) {
			return false;
		}
		if (created && this.snapshotNow().complete && this.projectByRoot(dir)) {
			return false;
		}
		log.info(`Маркер проекта ${created ? 'появился' : 'удалён'}: ${dir}`);
		forgetSubProjectDecision(dir);
		invalidateProjectLayoutsContaining(dir);
		this.requestRefresh();
		return true;
	}

	projectFileEdited(file: string): boolean {
		const normalized = file.replace(/\\/g, '/');
		const dir = normalized.endsWith(`/${AGT_INFOBASE_LINKS_REL_PATH.replace(/\\/g, '/')}`)
			? path.dirname(path.dirname(file))
			: path.dirname(file);
		if (!this.projectByRoot(dir)) {
			return false;
		}
		this.forceProjectsEvent = true;
		this.scheduleRefresh();
		return true;
	}

	pathsRemoved(removed: readonly string[], added: readonly string[] = []): boolean {
		const touched =
			removed.some((target) => this.touchesKnown(target)) ||
			added.some((target, index) => this.renameReveals(removed.at(index), target));
		if (!touched) {
			return false;
		}
		for (const target of removed) {
			invalidateProjectLayoutsAffectedBy(target);
		}
		for (const target of added) {
			invalidateProjectLayoutsContaining(target);
		}
		this.requestRefresh();
		return true;
	}

	updateCurrent(): void {
		const change = this.recomputeCurrent();
		if (change) {
			this.publishKindContext();
			outsideProject(() => this.currentChanged.fire(change));
		}
	}

	dispose(): void {
		this.cancelScheduled();
		this.projectsChanged.dispose();
		this.currentChanged.dispose();
	}

	private requestRefresh(): void {
		const notify = this.bindings.notifyLayout;
		outsideProject(() => (notify ? notify({ projects: true }) : this.scheduleRefresh()));
	}

	private touchesKnown(target: string): boolean {
		const snapshot = this.snapshotNow();
		const roots = [
			...snapshot.projects.flatMap((project) => [project.root, ...(project.configuration ? [project.configuration.dir] : [])]),
			...snapshot.candidates.flatMap((candidate) => [candidate.root, candidate.configuration.dir]),
		];
		return roots.some((root) => sameOrUnder(root, target));
	}

	private partialSnapshot(): WorkspaceProjectsSnapshot {
		const previous = this.snapshotNow();
		const projectsList: WorkspaceProject[] = [];
		const candidates: ProjectCandidate[] = [];
		const seen = new Set<string>();
		for (const folder of this.options.folders()) {
			const key = projectRootKey(folder.root);
			const inFolder = (item: { folder: string }) => projectRootKey(item.folder) === key;
			const root = normalizeProjectRoot(folder.root);
			const known = previous.projects.filter(inFolder);
			if (hasProjectMarkerSync(root) && !known.some((project) => projectRootKey(project.root) === key)) {
				const immediate = createImmediateProject(root, folder.name);
				if (immediate) {
					known.unshift(immediate);
				}
			}
			for (const project of known) {
				const projectKey = projectRootKey(project.root);
				if (!seen.has(projectKey)) {
					seen.add(projectKey);
					projectsList.push(project);
				}
			}
			candidates.push(...previous.candidates.filter(inFolder));
		}
		return { projects: projectsList, candidates: withDisplayNames(uniqueCandidates(candidates), projectsList), complete: false };
	}

	private persisted(): string | undefined {
		return this.bindings.memento ? this.bindings.memento.get<string>(CURRENT_PROJECT_KEY) : this.selection;
	}

	private canonical(root: string): string {
		const folder = this.options.folders().find((item) => sameProjectRoot(item.root, root));
		return this.projectByRoot(root)?.root ?? (folder ? normalizeProjectRoot(folder.root) : normalizeProjectRoot(root));
	}

	private isProject(root: string): boolean {
		const snapshot = this.snapshotNow();
		if (snapshot.projects.some((project) => sameProjectRoot(project.root, root))) {
			return true;
		}
		return !snapshot.complete && hasProjectMarkerSync(root) && this.reachable(root);
	}

	private reachable(target: string): boolean {
		const folder = this.folderOf(target);
		if (!folder || isExcludedFromLayout(folder.root, target)) {
			return false;
		}
		if (sameProjectRoot(target, folder.root)) {
			return true;
		}
		for (let dir = path.dirname(path.resolve(target)); sameOrUnder(dir, folder.root); dir = path.dirname(dir)) {
			if (stopsLayoutWalk(dir)) {
				return false;
			}
			if (sameProjectRoot(dir, folder.root)) {
				break;
			}
		}
		return true;
	}

	private renameReveals(previous: string | undefined, target: string): boolean {
		if (hasProjectMarkerSync(target)) {
			return true;
		}
		if ((previous !== undefined && this.reachable(previous)) || !this.reachable(target)) {
			return false;
		}
		try {
			return statSync(target).isDirectory();
		} catch {
			return false;
		}
	}

	private isOwnProjectFile(dir: string): boolean {
		for (const [key, own] of this.ownProjectFiles) {
			this.forgetOwnProjectFile(key, own);
		}
		return this.ownProjectFiles.has(projectRootKey(dir));
	}

	private forgetOwnProjectFile(key: string, own: { pending: number; until: number }): void {
		if (own.pending === 0 && own.until < Date.now() && this.ownProjectFiles.get(key) === own) {
			this.ownProjectFiles.delete(key);
		}
	}

	private resolve(): string | undefined {
		const root = resolveCurrentRoot({
			persisted: this.persisted(),
			defaultSetting: this.options.defaultSetting?.(),
			folders: this.options.folders(),
			projects: this.snapshotNow().projects,
			isProject: (candidate) => this.isProject(candidate),
		});
		return root === undefined ? undefined : this.canonical(root);
	}

	private recomputeCurrent(): CurrentProjectChange | undefined {
		const previous = this.current;
		const current = this.resolve();
		this.current = current;
		const same = previous === undefined || current === undefined ? previous === current : sameProjectRoot(previous, current);
		return same ? undefined : { previous, current };
	}

	private publishContext(): void {
		const setContext = this.bindings.setContext;
		if (!setContext) {
			return;
		}
		const snapshot = this.snapshotNow();
		setContext(IS_1C_PROJECT_CONTEXT, snapshot.projects.length > 0);
		setContext(MULTIPLE_PROJECTS_CONTEXT, snapshot.projects.length > 1);
		setContext(HAS_CANDIDATES_CONTEXT, snapshot.candidates.length > 0);
		setContext(DETECTING_CONTEXT, !this.detected);
		this.publishKindContext();
	}

	private publishKindContext(): void {
		const root = this.current;
		this.bindings.setContext?.(PROJECT_KIND_CONTEXT, (root === undefined ? undefined : this.projectByRoot(root)?.kind) ?? '');
	}

	private detect(): Promise<WorkspaceProjectsSnapshot> {
		const generation = this.generation;
		if (this.snapshot?.complete && this.detectedGeneration === generation) {
			return Promise.resolve(this.snapshot);
		}
		if (this.detection?.generation === generation) {
			return this.detection.promise;
		}
		const folders = this.options.folders();
		const promise = outsideProject(() =>
			detectWorkspaceProjects(folders)
				.catch((): WorkspaceProjectsSnapshot => ({ projects: rootProjectsOf(folders), candidates: [], complete: true }))
				.then((next): WorkspaceProjectsSnapshot | Promise<WorkspaceProjectsSnapshot> => {
					if (generation !== this.generation) {
						return this.detect();
					}
					this.detectedGeneration = generation;
					this.apply(next);
					return next;
				})
		);
		this.detection = { generation, promise };
		return promise;
	}

	private logProjects(previous: WorkspaceProjectsSnapshot | undefined, next: WorkspaceProjectsSnapshot): void {
		const roots = next.projects.map((project) => project.root).join(', ');
		const was = previous ? `, было ${previous.projects.length}` : '';
		log.info(`проектов в окне: ${next.projects.length}${was}${roots ? `: ${roots}` : ''}`);
		if (next.projects.length > 0) {
			return;
		}
		const folders = this.options.folders().map((folder) => folder.root);
		log.warn(`проектов нет, панели проекта скрыты; папки окна: ${folders.join(', ') || 'нет'}`);
	}

	private apply(next: WorkspaceProjectsSnapshot): void {
		const previous = this.snapshot;
		this.snapshot = next;
		const firstComplete = next.complete && !this.detected;
		const forced = next.complete && this.forceProjectsEvent;
		if (next.complete) {
			this.detected = true;
			this.forceProjectsEvent = false;
		}
		const change = this.recomputeCurrent();
		const listChanged = !previous || snapshotSignature(previous) !== snapshotSignature(next);
		if (listChanged || firstComplete) {
			this.publishContext();
		} else if (change) {
			this.publishKindContext();
		}
		if (next.complete && (listChanged || firstComplete)) {
			this.logProjects(firstComplete ? undefined : previous, next);
		}
		outsideProject(() => {
			if (listChanged || forced) {
				this.projectsChanged.fire();
			}
			if (change) {
				this.currentChanged.fire(change);
			}
		});
	}
}

export function workspaceFolderRefs(): WorkspaceFolderRef[] {
	return (vscode.workspace.workspaceFolders ?? [])
		.filter((folder) => folder.uri.scheme === 'file')
		.map((folder) => ({ name: folder.name, root: folder.uri.fsPath }));
}

let service: WorkspaceProjects | undefined;
let workspaceState: vscode.Memento | undefined;

export function getWorkspaceProjectsService(): WorkspaceProjects {
	service ??= new WorkspaceProjects({
		folders: workspaceFolderRefs,
		defaultSetting: () => vscode.workspace.getConfiguration('1c-agy-tools').get<string>('project.default'),
	});
	return service;
}

export function setWorkspaceMemento(memento: vscode.Memento | undefined): void {
	workspaceState = memento;
}

export function workspaceMemento(): vscode.Memento | undefined {
	return workspaceState;
}

export function currentRoot(): string | undefined {
	return getWorkspaceProjectsService().currentRoot();
}

export function currentProject(): WorkspaceProject | undefined {
	return getWorkspaceProjectsService().currentProject();
}

export function projectByRoot(root: string): WorkspaceProject | undefined {
	return getWorkspaceProjectsService().projectByRoot(root);
}

export function projectOf(target: vscode.Uri | string): string | undefined {
	return getWorkspaceProjectsService().projectOf(target);
}

export function workspaceFolderOf(
	root: string,
	folders: readonly vscode.WorkspaceFolder[] = vscode.workspace.workspaceFolders ?? []
): vscode.WorkspaceFolder | undefined {
	const refs = folders.filter((folder) => folder.uri.scheme === 'file').map((folder) => ({ root: folder.uri.fsPath, folder }));
	return deepestProject(refs, root)?.folder;
}

export function projectScanRoots(): ProjectScanRoot[] {
	return getWorkspaceProjectsService().scanRoots();
}

export function listProjects(): Promise<WorkspaceProject[]> {
	return getWorkspaceProjectsService().listProjects();
}

export function listCandidates(): Promise<ProjectCandidate[]> {
	return getWorkspaceProjectsService().listCandidates();
}

export function projectsSnapshot(): WorkspaceProjectsSnapshot {
	return getWorkspaceProjectsService().snapshotNow();
}

export function hasProjects(): boolean {
	return getWorkspaceProjectsService().hasProjects();
}

export function selectProject(root: string): Promise<boolean> {
	return getWorkspaceProjectsService().selectProject(root);
}

export function createProjectFile(dir: string, options?: CreateProjectFileOptions): Promise<string> {
	return getWorkspaceProjectsService().createProjectFile(dir, options);
}

export async function refreshProjects(): Promise<void> {
	await getWorkspaceProjectsService().refresh();
}

export const onDidChangeProjects: vscode.Event<void> = (listener, thisArgs, disposables) =>
	getWorkspaceProjectsService().onDidChangeProjects(listener, thisArgs, disposables);

export const onDidChangeCurrentProject: vscode.Event<CurrentProjectChange> = (listener, thisArgs, disposables) =>
	getWorkspaceProjectsService().onDidChangeCurrentProject(listener, thisArgs, disposables);

/** Имя проекта для показа, различающее одноимённые проекты. */
export function projectDisplayName(project: WorkspaceProject, all: readonly WorkspaceProject[] = projectsSnapshot().projects): string {
	return distinctName(project, all, all);
}

// ---------------------------------------------------------------------------
// Project & Window Memento (absorbed from projectState.ts)
// ---------------------------------------------------------------------------

/** Полный ключ состояния проекта в workspaceState. */
export function projectStateKey(root: string, key: string): string {
	return `${PROJECT_STATE_PREFIX}${encodeURIComponent(projectRootKey(root))}:${key}`;
}

class MemoryMemento implements vscode.Memento {
	private readonly values = new Map<string, unknown>();

	keys(): readonly string[] {
		return [...this.values.keys()];
	}

	get<T>(key: string): T | undefined;
	get<T>(key: string, defaultValue: T): T;
	get<T>(key: string, defaultValue?: T): T | undefined {
		return this.values.has(key) ? (this.values.get(key) as T) : defaultValue;
	}

	update(key: string, value: unknown): Thenable<void> {
		if (value === undefined) {
			this.values.delete(key);
		} else {
			this.values.set(key, value);
		}
		return Promise.resolve();
	}
}

class PrefixedMemento implements vscode.Memento {
	constructor(
		private readonly base: vscode.Memento,
		private readonly prefix: string
	) {}

	keys(): readonly string[] {
		return this.base
			.keys()
			.filter((key) => key.startsWith(this.prefix))
			.map((key) => key.slice(this.prefix.length));
	}

	get<T>(key: string): T | undefined;
	get<T>(key: string, defaultValue: T): T;
	get<T>(key: string, defaultValue?: T): T | undefined {
		const value = this.base.get<T>(this.prefix + key);
		return value === undefined ? defaultValue : value;
	}

	update(key: string, value: unknown): Thenable<void> {
		return this.base.update(this.prefix + key, value);
	}
}

const detached = new MemoryMemento();

/** Состояние окна без проекта поверх workspaceState. */
export function windowMemento(base: vscode.Memento = workspaceMemento() ?? detached): vscode.Memento {
	return new PrefixedMemento(base, WINDOW_STATE_PREFIX);
}

/** Состояние проекта поверх workspaceState. */
export function projectMemento(
	root: string | undefined = currentRoot(),
	base: vscode.Memento = workspaceMemento() ?? detached
): vscode.Memento {
	return root === undefined ? windowMemento(base) : new PrefixedMemento(base, projectStateKey(root, ''));
}

/** Выбор проекта для запусков, как он сохранён. */
export interface ProjectLaunch {
	/** @deprecated Устаревшее поле; не используется при запуске */
	profile?: string;
	/** Выбранное окружение */
	environment?: string;
}

/** Окружение проекта, как оно сохранено, читается без переключения текущего проекта. */
export function readProjectLaunch(root: string): ProjectLaunch {
	const memento = projectMemento(root);
	const named = (key: string): string | undefined => {
		const value = memento.get<unknown>(key);
		return typeof value === 'string' && value.length > 0 ? value : undefined;
	};
	return {
		environment: named(ACTIVE_ENVIRONMENT_STATE),
	};
}
