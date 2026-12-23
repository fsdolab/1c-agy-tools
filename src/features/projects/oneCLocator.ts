/**
 * Локатор проектов 1С:
 * кэш в файле (globalStoragePath), асинхронный поиск через `fs.promises.readdir`
 * по `.project` (`V8ConfigurationNature`, `V8ExtensionNature`, `V8ExternalObjectsNature`),
 * `DT-INF/PROJECT.PMF`, `Configuration.mdo`, `Configuration.xml` и `.agt/infobase-links.json`
 * с автоматическим подхватом папок открытой рабочей области.
 */

import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';

import { directoryKey, sameOrUnder, scanOneCProjectsAsync } from '../../shared/projectLayout';
import { expandHomePath, expandWithGlobPatterns, updateWithPathSeparator } from './projectsPathUtils';

/**
 * Простое сопоставление с glob-подобным шаблоном (matchBase: только по последнему сегменту пути).
 * Достаточно для проектных ignorePatterns (*node_modules*, .git и т.п.).
 */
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

	constructor(private readonly context: vscode.ExtensionContext) {
		this.cacheFilePath = path.join(context.globalStoragePath, CACHE_FILENAME);
		this.refreshConfig();
		this.initializeCfg();
	}

	private isFolderIgnored(folderName: string): boolean {
		const matches = this.ignoredFolders.filter((f) => matchIgnorePattern(folderName, f));
		return matches.length > 0;
	}

	private workspaceFolderPaths(): string[] {
		return (vscode.workspace.workspaceFolders ?? [])
			.filter((folder) => folder.uri.scheme === 'file')
			.map((folder) => folder.uri.fsPath);
	}

	private refreshConfig(): void {
		const config = vscode.workspace.getConfiguration('1c-agy-tools');
		const folders = config.get<string[]>('projects.path.baseFolders');
		this.baseFolders = Array.isArray(folders) ? folders.filter((p): p is string => typeof p === 'string' && p.length > 0) : [];
		const patterns = config.get<string[]>('projects.ignorePatterns');
		this.ignoredFolders = Array.isArray(patterns) ? patterns.filter((p): p is string => typeof p === 'string') : [];
		this.maxDepth = config.get<number>('projects.maxDepthRecursion', 0);
		this.useCachedProjects = config.get<boolean>('projects.cacheBetweenSessions', true);
	}

	private initializeCfg(): void {
		if (!this.useCachedProjects || !fs.existsSync(this.cacheFilePath)) {
			return;
		}
		try {
			const raw = fs.readFileSync(this.cacheFilePath, 'utf8');
			const data = JSON.parse(raw) as CacheShape;
			if (Array.isArray(data.paths) && Array.isArray(data.baseFolders) && Array.isArray(data.ignorePatterns)) {
				this.projectList = data.paths.map((p) => path.normalize(p));
				this.alreadyLocated = true;
			}
		} catch {
			this.deleteCacheFile();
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
			// ignore
		}
	}

	public isAlreadyLocated(): boolean {
		return this.alreadyLocated;
	}

	public deleteCacheFile(): void {
		if (fs.existsSync(this.cacheFilePath)) {
			try {
				fs.unlinkSync(this.cacheFilePath);
			} catch {
				// ignore
			}
		}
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
			try {
				if (fs.existsSync(norm) && fs.statSync(norm).isDirectory()) {
					validDirs.push(norm);
				}
			} catch {
				// пропускаем недоступный или отсутствующий каталог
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
		this.refreshConfig();
		this.projectList = [];
		this.deleteCacheFile();
		this.alreadyLocated = false;
		await this.locateProjects();
		return true;
	}
}
