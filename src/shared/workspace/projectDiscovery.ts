/**
 * Чистое Node-обнаружение проектов 1С в папках рабочей области (0 импортов `vscode`,
 * 0 `sync_fs` в `detectWorkspaceProjects`).
 *
 * @module workspace/projectDiscovery
 */

import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../projectStateDir';
import {
	directoryKey,
	hasAgyProjectMarkers,
	hasAgyProjectMarkersSync,
	hasEdtProjectFiles,
	hasEdtProjectFilesSync,
	hasEdtSourceMarkers,
	hasEdtSourceMarkersSync,
	isExcludedFromLayout,
	projectKindOf,
	readEdtProjectMetadata,
	readEdtProjectMetadataSync,
	resolveProjectLayout,
	sameOrUnder,
	testsDirectoryName,
	type ProjectKind,
	type ProjectLayout,
	type SourceRoot,
} from './layoutScanner';

/** Папка рабочей области. */
export interface WorkspaceFolderRef {
	name: string;
	/** Абсолютный путь. */
	root: string;
}

/** Проект 1С. */
export interface WorkspaceProject {
	/** Абсолютный корень проекта 1C:EDT, Конфигуратора или AGY/1C. */
	root: string;
	/** Имя папки рабочей области у проекта в корне папки, иначе имя каталога. */
	name: string;
	/** Корень папки рабочей области, в которой лежит проект. */
	folder: string;
	/** Корень проекта, внутри которого лежит подпроект. */
	parent?: string;
	/** Лежит внутри другого проекта. */
	subProject: boolean;
	/** Конфигурация из раскладки проекта; нет до полного обнаружения и без исходного кода. */
	configuration?: SourceRoot;
	/** Вид проекта, см. {@link projectKindOf}; нет до полного обнаружения. */
	kind?: ProjectKind;
	/** Версия платформы из `DT-INF/PROJECT.PMF` (`Runtime-Version`). */
	runtimeVersion?: string;
	/** Имя базового проекта из `DT-INF/PROJECT.PMF` (`Base-Project`). */
	baseProject?: string;
	/** Имя проекта 1C:EDT из `.project` (`<name>`). */
	edtProjectName?: string;
}

/** Откуда взялся не проект. */
export type ProjectCandidateKind = 'folder' | 'extraConfiguration';

/** Исходный код конфигурации без собственного корня проекта. */
export interface ProjectCandidate {
	/** Каталог, в который ставится файл проекта (`.agt/infobase-links.json`). */
	root: string;
	/** Имя папки рабочей области или имя каталога. */
	name: string;
	/** Имя для показа, различающее одноимённые кандидаты. */
	displayName?: string;
	/** Корень папки рабочей области. */
	folder: string;
	/** Проект, внутри которого найдена вторая конфигурация. */
	parent?: string;
	kind: ProjectCandidateKind;
	configuration: SourceRoot;
}

/** Найденные проекты и не проекты. */
export interface WorkspaceProjectsSnapshot {
	/** По порядку папок, за каждым проектом его подпроекты. */
	projects: WorkspaceProject[];
	candidates: ProjectCandidate[];
	/** false: полный обход ещё не закончен, известны корневые проекты и найденное прошлым обходом. */
	complete: boolean;
}

/** Смена текущего проекта. */
export interface CurrentProjectChange {
	previous: string | undefined;
	current: string | undefined;
}

/** Каталог, в котором ищутся файлы проекта. */
export interface ProjectScanRoot {
	root: string;
	/** Абсолютные каталоги внутри root, которые принадлежат другим проектам или папкам. */
	excludeDirs: string[];
}

/** Как инициализировать проект (`.agt/infobase-links.json`). */
export interface CreateProjectFileOptions {
	/** Перезаписать существующий файл. */
	overwrite?: boolean;
	/** Сделать новый проект текущим; по умолчанию true. */
	select?: boolean;
}

/** Файл инициализации проекта уже есть, а перезапись не запрошена. */
export class ProjectFileExistsError extends Error {
	constructor(readonly file: string) {
		super(`Файл проекта уже есть: ${file}`);
		this.name = 'ProjectFileExistsError';
	}
}

/**
 * Корень в едином написании: абсолютный, на Windows буква диска строчная.
 */
export function normalizeProjectRoot(root: string): string {
	const resolved = path.resolve(root);
	return process.platform === 'win32' ? resolved.replace(/^[A-Z](?=:)/, (drive) => drive.toLowerCase()) : resolved;
}

/** Ключ корня для сравнения, словарей и имён ключей состояния; на Windows без учёта регистра. */
export function projectRootKey(root: string): string {
	return directoryKey(root);
}

/** Один и тот же каталог; на Windows регистр не важен. */
export function sameProjectRoot(left: string, right: string): boolean {
	return projectRootKey(left) === projectRootKey(right);
}

/** Каталог проекта для найденной конфигурации: у выгрузки `<p>/src/cf` это `<p>`, иначе каталог конфигурации. */
export function projectTargetDir(configuration: SourceRoot, parentRoot?: string): string {
	const dir = path.resolve(configuration.dir);
	const parent = path.dirname(dir);
	const target =
		configuration.format === 'designer' && path.basename(dir) === 'cf' && path.basename(parent) === 'src'
			? path.dirname(parent)
			: dir;
	if (parentRoot !== undefined && (sameProjectRoot(target, parentRoot) || !sameOrUnder(target, parentRoot))) {
		return dir;
	}
	return target;
}

async function layoutOf(root: string): Promise<ProjectLayout | undefined> {
	try {
		return await resolveProjectLayout(root);
	} catch {
		return undefined;
	}
}

export function hasStandaloneEdtMarkerSync(root: string): boolean {
	return hasEdtProjectFilesSync(root) || hasEdtSourceMarkersSync(root);
}

export function hasProjectMarkerSync(root: string): boolean {
	return hasStandaloneEdtMarkerSync(root) || hasAgyProjectMarkersSync(root);
}

function createImmediateEdtProject(root: string, name: string): WorkspaceProject {
	const edtMeta = readEdtProjectMetadataSync(root);
	return {
		root,
		name,
		folder: root,
		subProject: false,
		kind: 'edt',
		...(edtMeta?.runtimeVersion ? { runtimeVersion: edtMeta.runtimeVersion } : {}),
		...(edtMeta?.baseProject ? { baseProject: edtMeta.baseProject } : {}),
		...(edtMeta?.projectName ? { edtProjectName: edtMeta.projectName } : {}),
	};
}

export function createImmediateProject(root: string, name: string): WorkspaceProject | undefined {
	if (hasStandaloneEdtMarkerSync(root)) {
		return createImmediateEdtProject(root, name);
	}
	if (hasAgyProjectMarkersSync(root)) {
		return { root, name, folder: root, subProject: false, kind: 'onec' };
	}
	return undefined;
}

/** Корневые проекты: папки с маркерами EDT или AGY/1C в корне, без обхода. */
export function rootProjectsOf(folders: readonly WorkspaceFolderRef[]): WorkspaceProject[] {
	const result: WorkspaceProject[] = [];
	for (const folder of folders) {
		const root = normalizeProjectRoot(folder.root);
		const immediate = createImmediateProject(root, folder.name);
		if (immediate) {
			result.push(immediate);
		}
	}
	return result;
}

/** Папки рабочей области строго внутри каталога: для него это границы обхода. */
export function nestedWorkspaceFolders(folders: readonly WorkspaceFolderRef[], root: string): string[] {
	const key = projectRootKey(root);
	return folders
		.filter((folder) => projectRootKey(folder.root) !== key && sameOrUnder(folder.root, root))
		.map((folder) => normalizeProjectRoot(folder.root));
}

/** Не проекты без повторов корня; папка рабочей области важнее второй конфигурации. */
export function uniqueCandidates(candidates: readonly ProjectCandidate[]): ProjectCandidate[] {
	const result: ProjectCandidate[] = [];
	const index = new Map<string, number>();
	for (const candidate of candidates) {
		const key = projectRootKey(candidate.root);
		const at = index.get(key);
		if (at === undefined) {
			index.set(key, result.length);
			result.push(candidate);
		} else if (candidate.kind === 'folder' && result[at].kind !== 'folder') {
			result[at] = candidate;
		}
	}
	return result;
}

const PROJECT_DISCOVERY_SKIP = new Set(['node_modules', 'oscript_modules', 'Ext', 'out', 'dist', 'target', 'coverage']);

interface DiscoveredNestedProject {
	dir: string;
	edt: boolean;
}

async function discoverNestedProjectDirs(root: string, excludeKeys: ReadonlySet<string>): Promise<DiscoveredNestedProject[]> {
	const found: DiscoveredNestedProject[] = [];
	const testsName = testsDirectoryName(root).toLowerCase();

	const walkDir = async (dir: string): Promise<void> => {
		let entries: Dirent[];
		try {
			entries = await fs.readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
		for (const entry of entries) {
			if (!entry.isDirectory()) {
				continue;
			}
			if (entry.name.startsWith('.') || PROJECT_DISCOVERY_SKIP.has(entry.name) || entry.name.toLowerCase() === testsName) {
				continue;
			}
			const child = normalizeProjectRoot(path.join(dir, entry.name));
			const key = projectRootKey(child);
			if (excludeKeys.has(key) || isExcludedFromLayout(root, child)) {
				continue;
			}
			if ((await hasEdtProjectFiles(child)) || (await hasEdtSourceMarkers(child))) {
				found.push({ dir: child, edt: true });
				continue;
			}
			if (await hasAgyProjectMarkers(child)) {
				found.push({ dir: child, edt: false });
				continue;
			}
			await walkDir(child);
		}
	};

	await walkDir(root);
	return found;
}

/**
 * Проекты, подпроекты и не проекты всех папок рабочей области (0 `sync_fs`).
 */
export async function detectWorkspaceProjects(folders: readonly WorkspaceFolderRef[]): Promise<WorkspaceProjectsSnapshot> {
	const projects: WorkspaceProject[] = [];
	const candidates: ProjectCandidate[] = [];
	const folderKeys = new Set(folders.map((folder) => projectRootKey(folder.root)));
	const seen = new Set<string>();

	const visit = async (project: WorkspaceProject): Promise<void> => {
		const key = projectRootKey(project.root);
		if (seen.has(key)) {
			return;
		}
		seen.add(key);
		const [layout, hasAgy, edtMeta] = await Promise.all([
			layoutOf(project.root),
			hasAgyProjectMarkers(project.root),
			readEdtProjectMetadata(project.root),
		]);
		const extensionRoot =
			edtMeta && !layout?.configuration
				? layout?.extensions.find((ext) => sameProjectRoot(ext.dir, project.root))
				: undefined;
		const kind: ProjectKind | undefined =
			(layout ? projectKindOf(layout) : undefined) ??
			(edtMeta ? 'edt' : undefined) ??
			(hasAgy ? 'onec' : undefined);
		projects.push({
			...project,
			configuration: layout?.configuration ?? extensionRoot,
			kind,
			...(edtMeta?.runtimeVersion ? { runtimeVersion: edtMeta.runtimeVersion } : {}),
			...(edtMeta?.baseProject ? { baseProject: edtMeta.baseProject } : {}),
			...(edtMeta?.projectName ? { edtProjectName: edtMeta.projectName } : {}),
		});
		for (const other of layout?.others ?? []) {
			const root = normalizeProjectRoot(projectTargetDir(other, project.root));
			candidates.push({
				root,
				name: path.basename(root),
				folder: project.folder,
				parent: project.root,
				kind: 'extraConfiguration',
				configuration: other,
			});
		}
		for (const dir of layout?.subProjects ?? []) {
			if (!folderKeys.has(projectRootKey(dir))) {
				const root = normalizeProjectRoot(dir);
				await visit({ root, name: path.basename(root), folder: project.folder, parent: project.root, subProject: true });
			}
		}
	};

	const visitEdt = async (project: WorkspaceProject): Promise<void> => {
		const key = projectRootKey(project.root);
		if (seen.has(key)) {
			return;
		}
		seen.add(key);
		const [layout, edtMeta] = await Promise.all([layoutOf(project.root), readEdtProjectMetadata(project.root)]);
		const extensionRoot = !layout?.configuration
			? layout?.extensions.find((ext) => sameProjectRoot(ext.dir, project.root))
			: undefined;
		projects.push({
			...project,
			configuration: layout?.configuration ?? extensionRoot,
			kind: 'edt',
			...(edtMeta?.runtimeVersion ? { runtimeVersion: edtMeta.runtimeVersion } : {}),
			...(edtMeta?.baseProject ? { baseProject: edtMeta.baseProject } : {}),
			...(edtMeta?.projectName ? { edtProjectName: edtMeta.projectName } : {}),
		});
		for (const dir of layout?.subProjects ?? []) {
			if (!folderKeys.has(projectRootKey(dir))) {
				const root = normalizeProjectRoot(dir);
				await visit({ root, name: path.basename(root), folder: project.folder, parent: project.root, subProject: true });
			}
		}
	};

	for (const folder of folders) {
		const root = normalizeProjectRoot(folder.root);
		const [hasEdtFiles, hasEdtSrc] = await Promise.all([hasEdtProjectFiles(root), hasEdtSourceMarkers(root)]);
		if (hasEdtFiles || hasEdtSrc) {
			await visitEdt({ root, name: folder.name, folder: root, subProject: false });
			continue;
		}
		if (await hasAgyProjectMarkers(root)) {
			await visit({ root, name: folder.name, folder: root, subProject: false });
			continue;
		}
		const layout = await layoutOf(root);
		const subProjectDirs = layout?.subProjects ?? [];
		const excludeKeys = new Set<string>([...folderKeys, ...subProjectDirs.map((dir) => projectRootKey(dir))]);
		const nestedDirs = await discoverNestedProjectDirs(root, excludeKeys);
		for (const nested of nestedDirs) {
			if (nested.edt) {
				await visitEdt({ root: nested.dir, name: path.basename(nested.dir), folder: root, subProject: false });
			} else {
				await visit({ root: nested.dir, name: path.basename(nested.dir), folder: root, subProject: false });
			}
		}
		for (const dir of subProjectDirs) {
			if (!folderKeys.has(projectRootKey(dir))) {
				const projectRoot = normalizeProjectRoot(dir);
				await visit({ root: projectRoot, name: path.basename(projectRoot), folder: root, subProject: false });
			}
		}
		if (layout?.configuration) {
			const configDir = layout.configuration.dir;
			const ownedByNestedProject = projects.some((p) => sameOrUnder(p.root, root) && sameOrUnder(configDir, p.root));
			if (!ownedByNestedProject) {
				candidates.push({ root, name: folder.name, folder: root, kind: 'folder', configuration: layout.configuration });
			}
		}
	}
	return { projects, candidates: withDisplayNames(uniqueCandidates(candidates), projects), complete: true };
}

/** Самый глубокий проект (или папка), внутри которого лежит путь. */
export function deepestProject<T extends { root: string }>(projects: readonly T[], target: string): T | undefined {
	let found: T | undefined;
	for (const project of projects) {
		if (sameOrUnder(target, project.root) && (!found || path.resolve(project.root).length > path.resolve(found.root).length)) {
			found = project;
		}
	}
	return found;
}

/** Корни, которые может означать настройка проекта по умолчанию. */
export function defaultProjectPaths(value: string | undefined, folders: readonly WorkspaceFolderRef[]): string[] {
	const trimmed = value?.trim();
	if (!trimmed) {
		return [];
	}
	if (path.isAbsolute(trimmed)) {
		return [normalizeProjectRoot(trimmed)];
	}
	const first = folders.at(0);
	return [
		...(first ? [normalizeProjectRoot(path.join(first.root, trimmed))] : []),
		...folders.filter((folder) => folder.name === trimmed).map((folder) => normalizeProjectRoot(folder.root)),
	];
}

/** Что известно для выбора текущего проекта. */
export interface CurrentRootInputs {
	override?: string;
	persisted?: string;
	defaultSetting?: string;
	folders: readonly WorkspaceFolderRef[];
	projects: readonly WorkspaceProject[];
	isProject: (root: string) => boolean;
}

/** Проект в корне папки рабочей области, а не найденный обходом внутри неё. */
export function isFolderRootProject(project: WorkspaceProject): boolean {
	return sameProjectRoot(project.root, project.folder);
}

/** Текущий корень по приоритету выбора. */
export function resolveCurrentRoot(inputs: CurrentRootInputs): string | undefined {
	if (inputs.override !== undefined) {
		return normalizeProjectRoot(inputs.override);
	}
	if (inputs.persisted !== undefined && inputs.isProject(inputs.persisted)) {
		return normalizeProjectRoot(inputs.persisted);
	}
	const configured = defaultProjectPaths(inputs.defaultSetting, inputs.folders).find((root) => inputs.isProject(root));
	if (configured !== undefined) {
		return configured;
	}
	const first = inputs.projects.find(isFolderRootProject) ?? inputs.projects.find((project) => !project.subProject);
	if (first) {
		return first.root;
	}
	return inputs.folders.length === 1 ? normalizeProjectRoot(inputs.folders[0].root) : undefined;
}

interface NamedRoot {
	root: string;
	name: string;
	folder: string;
	parent?: string;
}

export function distinctName<T extends NamedRoot>(item: T, all: readonly T[], projects: readonly WorkspaceProject[]): string {
	const key = projectRootKey(item.root);
	const group = [item, ...all.filter((other) => other.name === item.name && projectRootKey(other.root) !== key)];
	if (group.length === 1) {
		return item.name;
	}
	const distinct = (label: (entry: T) => string) => new Set(group.map(label)).size === group.length;
	const byParent = (entry: T) => {
		const parentRoot = entry.parent;
		const parent = parentRoot === undefined ? undefined : projects.find((other) => sameProjectRoot(other.root, parentRoot));
		return parent ? `${entry.name} (${parent.name})` : entry.name;
	};
	if (distinct(byParent)) {
		return byParent(item);
	}
	const byPath = (entry: T) =>
		`${entry.name} (${path.relative(path.dirname(entry.folder), entry.root).split(path.sep).join('/')})`;
	if (distinct(byPath)) {
		return byPath(item);
	}
	return `${item.name} (${item.root})`;
}

export function withDisplayNames(candidates: readonly ProjectCandidate[], projects: readonly WorkspaceProject[]): ProjectCandidate[] {
	return candidates.map((candidate) => ({ ...candidate, displayName: distinctName(candidate, candidates, projects) }));
}

function outermost(dirs: readonly string[]): string[] {
	const unique = [...new Map(dirs.map((dir) => [projectRootKey(dir), dir])).values()];
	return unique.filter((dir) => !unique.some((other) => !sameProjectRoot(other, dir) && sameOrUnder(dir, other)));
}

/** Каталоги для поиска файлов проектов. */
export function scanRootsOf(
	snapshot: WorkspaceProjectsSnapshot,
	folders: readonly WorkspaceFolderRef[],
	fallbackRoot?: string
): ProjectScanRoot[] {
	if (snapshot.projects.length === 0) {
		return fallbackRoot === undefined ? [] : [{ root: fallbackRoot, excludeDirs: outermost(nestedWorkspaceFolders(folders, fallbackRoot)) }];
	}
	return snapshot.projects.map((project) => {
		const inner = snapshot.projects
			.filter((other) => !sameProjectRoot(other.root, project.root) && sameOrUnder(other.root, project.root))
			.map((other) => other.root);
		return { root: project.root, excludeDirs: outermost([...inner, ...nestedWorkspaceFolders(folders, project.root)]) };
	});
}

/** Пишет `.agt/infobase-links.json` для инициализации проекта. */
export async function writeProjectFile(dir: string, overwrite = false): Promise<string> {
	const file = path.join(path.resolve(dir), AGT_INFOBASE_LINKS_REL_PATH);
	const content = `${JSON.stringify({ version: 1, links: [] }, null, 2)}\n`;
	await fs.mkdir(path.dirname(file), { recursive: true });
	try {
		await fs.writeFile(file, content, { encoding: 'utf-8', flag: overwrite ? 'w' : 'wx' });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
			throw new ProjectFileExistsError(file);
		}
		throw error;
	}
	return file;
}

export function snapshotSignature(snapshot: WorkspaceProjectsSnapshot): string {
	return JSON.stringify([
		snapshot.projects.map((project) => [
			project.root,
			project.name,
			project.folder,
			project.parent,
			project.subProject,
			project.configuration?.dir,
			project.configuration?.format,
			project.configuration?.name,
			project.configuration?.version,
			project.kind,
			project.runtimeVersion,
			project.baseProject,
			project.edtProjectName,
		]),
		snapshot.candidates.map((candidate) => [candidate.root, candidate.kind, candidate.parent, candidate.configuration.dir]),
	]);
}
