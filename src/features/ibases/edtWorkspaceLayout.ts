/**
 * Чистое (без `vscode`) планирование раскладки Workspace 1C:EDT
 * и безопасная миграция «плоских» EDT-проектов в стандартную структуру Workspace.
 *
 * По спецификации 1C:EDT корень Workspace (`-data <workspaceDir>`, содержит `.metadata/`)
 * и корень проекта (`<workspaceDir>/<ProjectName>/`, содержит `.project`, `DT-INF/PROJECT.PMF`, `src/`)
 * должны быть разнесены.
 *
 * @module edtWorkspaceLayout
 */

import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export type EdtCreateWorkspaceMode = 'newWorkspace' | 'existingWorkspace';

export type ProjectDeploymentLayout = 'grouped' | 'flat';

const KNOWN_EXTENSION_SLUGS: Readonly<Record<string, string>> = {
	основноерасширение: 'osn',
	osnovnoerasshirenie: 'osn',
	agy_коннекторданных: 'agy',
	agy_dataconnector: 'agy',
	вестоваров: 'vt',
	колонтитулы: 'kol',
};

const CYR_TO_LAT: Readonly<Record<string, string>> = {
	а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh',
	з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
	п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts',
	ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/**
 * Формирует короткий ASCII-идентификатор папки (`cfe/<slug>`) для расширения CFE
 * с поддержкой известных сокращений и гарантированной уникальностью в рамках `usedSlugs`.
 */
export function suggestExtensionSlug(extName: string, usedSlugs?: Set<string>): string {
	const raw = extName.trim().toLowerCase();
	let base = KNOWN_EXTENSION_SLUGS[raw];
	if (!base) {
		let translit = '';
		for (const ch of raw) {
			if (ch in CYR_TO_LAT) {
				translit += CYR_TO_LAT[ch];
			} else if (/[a-z0-9]/.test(ch)) {
				translit += ch;
			} else {
				translit += '-';
			}
		}
		base = translit.replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16).replace(/-+$/g, '');
	}
	if (!base) {
		base = 'ext';
	}
	if (!usedSlugs) {
		return base;
	}
	let candidate = base;
	let suffix = 2;
	while (usedSlugs.has(candidate)) {
		const suffixStr = `-${suffix}`;
		candidate = `${base.slice(0, Math.max(1, 16 - suffixStr.length))}${suffixStr}`;
		suffix += 1;
	}
	usedSlugs.add(candidate);
	return candidate;
}

export interface EdtWorkspaceExtensionPlan {
	readonly extName: string;
	readonly projectName: string;
	readonly projectDir: string;
	readonly baseProjectName: string;
	readonly slug?: string;
}

export interface EdtWorkspaceCreatePlan {
	readonly mode: EdtCreateWorkspaceMode;
	readonly deploymentLayout: ProjectDeploymentLayout;
	readonly workspaceDir: string;
	readonly projectName: string;
	readonly projectDir: string;
	readonly extensions: readonly EdtWorkspaceExtensionPlan[];
}

export interface FlatEdtInspection {
	readonly isFlat: boolean;
	readonly rootDir: string;
	readonly projectName: string;
	readonly hasDotProject: boolean;
	readonly hasPmf: boolean;
	readonly hasSrc: boolean;
	readonly hasRootMetadata: boolean;
	readonly foreignMetadataProjects: readonly string[];
	readonly targetProjectDir: string;
	readonly conflicts: readonly string[];
}

export interface FlatEdtMigrationResult {
	readonly ok: boolean;
	readonly workspaceDir: string;
	readonly projectDir: string;
	readonly projectName: string;
	readonly movedEntries: readonly string[];
	readonly metadataBackupDir?: string;
	readonly registeredInEdt: boolean;
	readonly warning?: string;
	readonly error?: string;
}

/** Записи корня проекта 1C:EDT, переносимые при миграции плоского проекта. */
export const EDT_PROJECT_MOVE_ENTRIES = [
	'.project',
	'.settings',
	'DT-INF',
	'src',
	'.classpath',
	'.buildpath',
	'META-INF',
] as const;

const UNSAFE_NAME_CHARS_RE = /[<>:"/\\|?*\x00-\x1f]+/g;

/**
 * Очищает имя проекта/каталога 1C:EDT от недопустимых символов и path-traversal.
 */
export function sanitizeEdtProjectName(raw: string, fallback = 'EdtProject'): string {
	const clean = (value: string): string => {
		let s = value.trim().replace(UNSAFE_NAME_CHARS_RE, '_');
		s = s.replace(/^[.\s]+|[.\s]+$/g, '');
		if (!s || s === '.' || s === '..' || /^[_\s.]+$/.test(s)) {
			return '';
		}
		return s;
	};
	const primary = clean(raw);
	if (primary) {
		return primary;
	}
	return clean(fallback) || 'EdtProject';
}

/**
 * Проверяет, что каталог является валидной рабочей областью 1C:EDT:
 * содержит подкаталог `.metadata/` и НЕ содержит `.project` прямо в корне.
 */
export function isValidEdtWorkspaceDir(dir: string): boolean {
	if (!dir || !dir.trim()) {
		return false;
	}
	try {
		const resolved = path.resolve(dir);
		if (!fssync.existsSync(resolved) || !fssync.statSync(resolved).isDirectory()) {
			return false;
		}
		const metadataDir = path.join(resolved, '.metadata');
		if (!fssync.existsSync(metadataDir) || !fssync.statSync(metadataDir).isDirectory()) {
			return false;
		}
		if (fssync.existsSync(path.join(resolved, '.project'))) {
			return false;
		}
		return true;
	} catch {
		return false;
	}
}

/**
 * Строит план размещения Workspace и проектов (основная конфигурация + расширения CFE)
 * для создания из информационной базы.
 */
export function planEdtWorkspaceCreate(input: {
	readonly mode: EdtCreateWorkspaceMode;
	readonly deploymentLayout?: ProjectDeploymentLayout;
	readonly baseDir: string;
	readonly workspaceName?: string;
	readonly projectName: string;
	readonly extensionNames?: readonly string[];
	readonly extensionSpecs?: ReadonlyArray<{ readonly extName: string; readonly projectName?: string; readonly slug?: string }>;
}): EdtWorkspaceCreatePlan {
	const deploymentLayout: ProjectDeploymentLayout = input.deploymentLayout ?? 'flat';
	const projectName = sanitizeEdtProjectName(input.projectName);
	const workspaceDir =
		input.mode === 'newWorkspace'
			? path.resolve(
					input.baseDir,
					sanitizeEdtProjectName(input.workspaceName?.trim() || projectName, projectName)
				)
			: path.resolve(input.baseDir);
	const projectDir =
		deploymentLayout === 'grouped'
			? path.join(workspaceDir, 'cfg', projectName)
			: path.join(workspaceDir, projectName);

	const extensions: EdtWorkspaceExtensionPlan[] = [];
	const seenExtNames = new Set<string>();
	const usedSlugs = new Set<string>();
	const specs: ReadonlyArray<{ readonly extName: string; readonly projectName?: string; readonly slug?: string }> =
		input.extensionSpecs ??
		(input.extensionNames ?? []).map((extName) => ({ extName }));

	for (const spec of specs) {
		const extName = spec.extName.trim();
		if (!extName) {
			continue;
		}
		const safeExt = sanitizeEdtProjectName(extName, 'Extension');
		const dedupKey = process.platform === 'win32' ? safeExt.toLowerCase() : safeExt;
		if (seenExtNames.has(dedupKey)) {
			continue;
		}
		seenExtNames.add(dedupKey);
		const extProjectName = spec.projectName?.trim()
			? sanitizeEdtProjectName(spec.projectName, `${projectName}.${safeExt}`)
			: `${projectName}.${safeExt}`;
		const slug = deploymentLayout === 'grouped'
			? suggestExtensionSlug(spec.slug?.trim() || extName, usedSlugs)
			: undefined;
		const extProjectDir = deploymentLayout === 'grouped' && slug
			? path.join(workspaceDir, 'cfe', slug, extProjectName)
			: path.join(workspaceDir, extProjectName);
		extensions.push({
			extName,
			projectName: extProjectName,
			projectDir: extProjectDir,
			baseProjectName: projectName,
			...(slug ? { slug } : {}),
		});
	}

	return {
		mode: input.mode,
		deploymentLayout,
		workspaceDir,
		projectName,
		projectDir,
		extensions,
	};
}

/**
 * Возвращает список каталогов, в которые мастер создания проекта из ИБ должен записать `.agt/infobase-links.json`.
 * В режиме `newWorkspace` запись выполняется только в корень Workspace (`plan.workspaceDir`),
 * чтобы не изолировать `<workspaceDir>/<ProjectName>` в отдельный `subProject` (`projectLayout.ts`).
 */
export function resolveWizardInfobaseLinkTargets(
	plan: EdtWorkspaceCreatePlan,
	importedExtensions: readonly string[]
): string[] {
	if (plan.mode === 'newWorkspace') {
		return [plan.workspaceDir];
	}
	const toKey = (dir: string): string =>
		process.platform === 'win32' ? path.resolve(dir).toLowerCase() : path.resolve(dir);
	const targets: string[] = [plan.workspaceDir, plan.projectDir];
	const seen = new Set<string>(targets.map(toKey));
	const importedSet = new Set<string>(importedExtensions.map(toKey));
	for (const ext of plan.extensions) {
		const extKey = toKey(ext.projectDir);
		if (importedSet.has(extKey) && !seen.has(extKey)) {
			seen.add(extKey);
			targets.push(ext.projectDir);
		}
	}
	return targets;
}

function isUnsafeProjectName(name: string, rootDir: string): boolean {
	if (!name || !name.trim()) {
		return true;
	}
	const trimmed = name.trim();
	if (trimmed === '.' || trimmed === '..' || trimmed.includes('..') || /[\\/]/.test(trimmed)) {
		return true;
	}
	if (/[\x00-\x1f<>:"|?*]/.test(trimmed)) {
		return true;
	}
	const resolvedTarget = path.resolve(rootDir, trimmed);
	return path.dirname(resolvedTarget) !== rootDir || path.basename(resolvedTarget) !== trimmed;
}

function readRawProjectNameFromDotProject(dotProjectPath: string, fallbackDirName: string): string {
	try {
		const xml = fssync.readFileSync(dotProjectPath, 'utf8');
		const descMatch = /<projectDescription\b[^>]*>[\s\S]*?<name>([^<]*)<\/name>/i.exec(xml);
		const anyMatch = descMatch ?? /<name>([^<]*)<\/name>/i.exec(xml);
		if (anyMatch) {
			return anyMatch[1].trim();
		}
	} catch {
		// fall back to directory basename
	}
	return fallbackDirName;
}

function sameProjectName(a: string, b: string): boolean {
	return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Синхронно инспектирует каталог на признаки «плоского» проекта 1C:EDT
 * (`.project` и `DT-INF/PROJECT.PMF` или `src/Configuration/Configuration.mdo` прямо в корне).
 */
export function inspectFlatEdtProjectSync(dir: string): FlatEdtInspection {
	const rootDir = path.resolve(dir);
	const dotProjectPath = path.join(rootDir, '.project');
	const pmfPath = path.join(rootDir, 'DT-INF', 'PROJECT.PMF');
	const configMdoPath = path.join(rootDir, 'src', 'Configuration', 'Configuration.mdo');
	const srcPath = path.join(rootDir, 'src');
	const rootMetadataPath = path.join(rootDir, '.metadata');

	let hasDotProject = false;
	try {
		hasDotProject = fssync.existsSync(dotProjectPath) && fssync.statSync(dotProjectPath).isFile();
	} catch {
		hasDotProject = false;
	}

	const hasPmf = fssync.existsSync(pmfPath);
	const hasConfigMdo = fssync.existsSync(configMdoPath);
	const hasSrc = fssync.existsSync(srcPath);
	const hasRootMetadata = fssync.existsSync(rootMetadataPath);

	const projectName = hasDotProject
		? readRawProjectNameFromDotProject(dotProjectPath, path.basename(rootDir))
		: path.basename(rootDir);

	const conflicts: string[] = [];
	const unsafeName = isUnsafeProjectName(projectName, rootDir);
	if (unsafeName) {
		conflicts.push(`Небезопасное или пустое имя проекта в .project: «${projectName}»`);
	}

	const targetProjectDir = unsafeName ? rootDir : path.join(rootDir, projectName);
	if (!unsafeName && fssync.existsSync(targetProjectDir)) {
		try {
			const st = fssync.statSync(targetProjectDir);
			if (!st.isDirectory()) {
				conflicts.push(`Целевой путь «${targetProjectDir}» уже существует и не является каталогом.`);
			} else if (fssync.readdirSync(targetProjectDir).length > 0) {
				conflicts.push(`Целевой каталог «${targetProjectDir}» уже существует и не пуст.`);
			}
		} catch (err) {
			conflicts.push(
				`Не удалось проверить целевой каталог «${targetProjectDir}»: ${err instanceof Error ? err.message : String(err)}`
			);
		}
	}

	const foreignMetadataProjects: string[] = [];
	const metadataProjectsDir = path.join(
		rootMetadataPath,
		'.plugins',
		'org.eclipse.core.resources',
		'.projects'
	);
	if (hasRootMetadata && fssync.existsSync(metadataProjectsDir)) {
		try {
			for (const entry of fssync.readdirSync(metadataProjectsDir, { withFileTypes: true })) {
				if (entry.name.startsWith('.')) {
					continue;
				}
				if (unsafeName || !sameProjectName(entry.name, projectName)) {
					foreignMetadataProjects.push(entry.name);
				}
			}
			foreignMetadataProjects.sort((a, b) => a.localeCompare(b));
		} catch {
			// ignore unreadable metadata subdir; backup/rename will handle lock errors
		}
	}

	const isFlat = hasDotProject && (hasPmf || hasConfigMdo);

	return {
		isFlat,
		rootDir,
		projectName,
		hasDotProject,
		hasPmf,
		hasSrc,
		hasRootMetadata,
		foreignMetadataProjects,
		targetProjectDir,
		conflicts,
	};
}

export interface FlatMigrationFsOps {
	rename(oldPath: string, newPath: string): Promise<void>;
	cp(src: string, dest: string, opts: { recursive: boolean; force?: boolean }): Promise<void>;
	rm(target: string, opts: { recursive: boolean; force?: boolean }): Promise<void>;
	mkdir(target: string, opts: { recursive: boolean }): Promise<string | undefined>;
	readdir(target: string): Promise<string[]>;
	rmdir(target: string): Promise<void>;
	existsSync(target: string): boolean;
}

const DEFAULT_FS_OPS: FlatMigrationFsOps = {
	rename: (o, n) => fs.rename(o, n),
	cp: (s, d, opts) => fs.cp(s, d, opts),
	rm: (t, opts) => fs.rm(t, opts),
	mkdir: (t, opts) => fs.mkdir(t, opts),
	readdir: (t) => fs.readdir(t),
	rmdir: (t) => fs.rmdir(t),
	existsSync: (t) => fssync.existsSync(t),
};

async function moveEntry(src: string, dest: string, fsOps: FlatMigrationFsOps): Promise<void> {
	try {
		await fsOps.rename(src, dest);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === 'EXDEV') {
			await fsOps.cp(src, dest, { recursive: true, force: true });
			await fsOps.rm(src, { recursive: true, force: true });
			return;
		}
		throw err;
	}
}

function formatMigrationFsError(err: unknown, contextLabel: string): string {
	const code = (err as NodeJS.ErrnoException)?.code;
	const msg = err instanceof Error ? err.message : String(err);
	if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
		return `${contextLabel} (${code}): каталог или файл занят другим процессом (возможно, запущена 1C:EDT с открытым .metadata/.lock). Закройте 1C:EDT и повторите миграцию. Детали: ${msg}`;
	}
	return `${contextLabel}: ${msg}`;
}

/**
 * Безопасно переносит плоский проект 1C:EDT из `<dir>` в `<dir>/<ProjectName>/`,
 * предварительно сохраняя `<dir>/.metadata/` в `<dir>/.agt/migration-backup/metadata-<timestamp>`,
 * сохраняя `.agt`, `.env`, `.vscode`, `.git` и пользовательские каталоги в корне `<dir>/`,
 * и копируя `.agt/infobase-links.json` (если есть) также в `<dir>/<ProjectName>/.agt/infobase-links.json`.
 */
export async function migrateFlatEdtProjectFiles(
	dir: string,
	options?: {
		readonly registerProject?: (
			workspaceDir: string,
			projectDir: string
		) => Promise<{ ok: boolean; error?: string }>;
		readonly fsOps?: FlatMigrationFsOps;
	}
): Promise<FlatEdtMigrationResult> {
	const fsOps = options?.fsOps ?? DEFAULT_FS_OPS;
	const inspection = inspectFlatEdtProjectSync(dir);
	const { rootDir, projectName, targetProjectDir } = inspection;

	if (!inspection.isFlat) {
		return {
			ok: false,
			workspaceDir: rootDir,
			projectDir: targetProjectDir,
			projectName,
			movedEntries: [],
			registeredInEdt: false,
			error: `Каталог «${rootDir}» не является плоским проектом 1C:EDT (требуются .project и DT-INF/PROJECT.PMF или src/Configuration/Configuration.mdo).`,
		};
	}

	if (isUnsafeProjectName(projectName, rootDir)) {
		return {
			ok: false,
			workspaceDir: rootDir,
			projectDir: targetProjectDir,
			projectName,
			movedEntries: [],
			registeredInEdt: false,
			error: `Недопустимое имя проекта «${projectName}» в .project.`,
		};
	}

	if (inspection.foreignMetadataProjects.length > 0) {
		return {
			ok: false,
			workspaceDir: rootDir,
			projectDir: targetProjectDir,
			projectName,
			movedEntries: [],
			registeredInEdt: false,
			error: `В «${rootDir}/.metadata» обнаружены другие проекты 1C:EDT: ${inspection.foreignMetadataProjects.join(', ')}. Миграция остановлена без изменения диска.`,
		};
	}

	if (inspection.conflicts.length > 0) {
		return {
			ok: false,
			workspaceDir: rootDir,
			projectDir: targetProjectDir,
			projectName,
			movedEntries: [],
			registeredInEdt: false,
			error: inspection.conflicts.join('; '),
		};
	}

	const metadataPath = path.join(rootDir, '.metadata');
	const backupRoot = path.join(rootDir, '.agt', 'migration-backup');
	const hadAgtDir = fsOps.existsSync(path.join(rootDir, '.agt'));
	const hadBackupRoot = fsOps.existsSync(backupRoot);
	let metadataBackupDir: string | undefined;

	if (inspection.hasRootMetadata && fsOps.existsSync(metadataPath)) {
		const stamp = new Date().toISOString().replace(/[:.]/g, '-');
		const candidateBackup = path.join(backupRoot, `metadata-${stamp}`);
		try {
			await fsOps.mkdir(backupRoot, { recursive: true });
			await moveEntry(metadataPath, candidateBackup, fsOps);
			metadataBackupDir = candidateBackup;
		} catch (err) {
			if (!hadBackupRoot && fsOps.existsSync(backupRoot)) {
				await fsOps.rmdir(backupRoot).catch(() => undefined);
			}
			if (!hadAgtDir && fsOps.existsSync(path.join(rootDir, '.agt'))) {
				await fsOps.rmdir(path.join(rootDir, '.agt')).catch(() => undefined);
			}
			return {
				ok: false,
				workspaceDir: rootDir,
				projectDir: targetProjectDir,
				projectName,
				movedEntries: [],
				registeredInEdt: false,
				error: formatMigrationFsError(err, 'Не удалось переместить .metadata/ в резервную копию'),
			};
		}
	}

	const targetExistedBefore = fsOps.existsSync(targetProjectDir);
	if (!targetExistedBefore) {
		try {
			await fsOps.mkdir(targetProjectDir, { recursive: true });
		} catch (err) {
			if (metadataBackupDir && fsOps.existsSync(metadataBackupDir)) {
				await moveEntry(metadataBackupDir, metadataPath, fsOps).catch(() => undefined);
			}
			return {
				ok: false,
				workspaceDir: rootDir,
				projectDir: targetProjectDir,
				projectName,
				movedEntries: [],
				registeredInEdt: false,
				error: formatMigrationFsError(err, `Не удалось создать целевой каталог «${targetProjectDir}»`),
			};
		}
	}

	const movedEntries: string[] = [];
	try {
		for (const entryName of EDT_PROJECT_MOVE_ENTRIES) {
			const srcPath = path.join(rootDir, entryName);
			if (!fsOps.existsSync(srcPath)) {
				continue;
			}
			const destPath = path.join(targetProjectDir, entryName);
			await moveEntry(srcPath, destPath, fsOps);
			movedEntries.push(entryName);
		}
	} catch (err) {
		// Полный откат уже перенесённых записей и резервной копии .metadata/
		for (const entryName of [...movedEntries].reverse()) {
			const srcPath = path.join(targetProjectDir, entryName);
			const destPath = path.join(rootDir, entryName);
			if (fsOps.existsSync(srcPath)) {
				await moveEntry(srcPath, destPath, fsOps).catch(() => undefined);
			}
		}
		if (!targetExistedBefore && fsOps.existsSync(targetProjectDir)) {
			const remaining = await fsOps.readdir(targetProjectDir).catch(() => ['non-empty']);
			if (remaining.length === 0) {
				await fsOps.rmdir(targetProjectDir).catch(() => undefined);
			}
		}
		if (metadataBackupDir && fsOps.existsSync(metadataBackupDir) && !fsOps.existsSync(metadataPath)) {
			await moveEntry(metadataBackupDir, metadataPath, fsOps).catch(() => undefined);
			if (!hadBackupRoot && fsOps.existsSync(backupRoot)) {
				await fsOps.rmdir(backupRoot).catch(() => undefined);
			}
			if (!hadAgtDir && fsOps.existsSync(path.join(rootDir, '.agt'))) {
				await fsOps.rmdir(path.join(rootDir, '.agt')).catch(() => undefined);
			}
		}
		return {
			ok: false,
			workspaceDir: rootDir,
			projectDir: targetProjectDir,
			projectName,
			movedEntries: [],
			registeredInEdt: false,
			error: formatMigrationFsError(err, 'Ошибка переноса файлов проекта (выполнен откат изменений)'),
		};
	}

	// Копируем .agt/infobase-links.json внутрь перенесённого проекта, сохраняя оригинал в Workspace
	const rootLinksFile = path.join(rootDir, '.agt', 'infobase-links.json');
	if (fsOps.existsSync(rootLinksFile)) {
		const targetAgtDir = path.join(targetProjectDir, '.agt');
		const targetLinksFile = path.join(targetAgtDir, 'infobase-links.json');
		try {
			await fsOps.mkdir(targetAgtDir, { recursive: true });
			await fsOps.cp(rootLinksFile, targetLinksFile, { recursive: false, force: true });
		} catch {
			// Не критично для структуры EDT; оригинал в корне Workspace сохранён
		}
	}

	if (!options?.registerProject) {
		return {
			ok: true,
			workspaceDir: rootDir,
			projectDir: targetProjectDir,
			projectName,
			movedEntries,
			...(metadataBackupDir ? { metadataBackupDir } : {}),
			registeredInEdt: false,
			warning: `Файлы проекта перенесены в «${targetProjectDir}», но регистрация в 1C:EDT не выполнялась (откройте рабочую область в 1C:EDT или выполните регистрацию позже).`,
		};
	}

	try {
		const reg = await options.registerProject(rootDir, targetProjectDir);
		if (reg.ok) {
			return {
				ok: true,
				workspaceDir: rootDir,
				projectDir: targetProjectDir,
				projectName,
				movedEntries,
				...(metadataBackupDir ? { metadataBackupDir } : {}),
				registeredInEdt: true,
			};
		}
		return {
			ok: true,
			workspaceDir: rootDir,
			projectDir: targetProjectDir,
			projectName,
			movedEntries,
			...(metadataBackupDir ? { metadataBackupDir } : {}),
			registeredInEdt: false,
			warning:
				reg.error?.trim() ||
				`Файлы проекта перенесены в «${targetProjectDir}», но не удалось зарегистрировать проект в 1C:EDT (откройте рабочую область в 1C:EDT вручную).`,
		};
	} catch (err) {
		return {
			ok: true,
			workspaceDir: rootDir,
			projectDir: targetProjectDir,
			projectName,
			movedEntries,
			...(metadataBackupDir ? { metadataBackupDir } : {}),
			registeredInEdt: false,
			warning: `Файлы проекта перенесены в «${targetProjectDir}», но регистрация в 1C:EDT завершилась с предупреждением: ${err instanceof Error ? err.message : String(err)}`,
		};
	}
}
