/**
 * Чистая (без `vscode`) логика инспекции раскладки проекта 1C:EDT (Схема Б `grouped` / Схема А `flat`),
 * реестра всех CFE-расширений, inline-валидации параметров `.env` и безопасной миграции
 * из плоской структуры в сгруппированную (`cfg/` + `cfe/<slug>/`).
 *
 * @module agy/projectExtensionsCore
 */

import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
	suggestExtensionSlug,
	type ProjectDeploymentLayout,
} from '../ibases/edtWorkspaceLayout';
import { parseAndMergeDotEnv } from './agyCore';

export type { ProjectDeploymentLayout };

export interface DetectedProjectExtension {
	readonly name: string;
	readonly synonym: string;
	readonly namePrefix: string;
	readonly purpose: string;
	readonly projectDirRel: string;
	readonly srcDirRel: string;
	readonly gitDirRel: string;
	readonly slug: string;
	readonly hasGit: boolean;
	readonly originUrl?: string;
	readonly isPrimary: boolean;
}

export interface InlineValidationHint {
	readonly field: string;
	readonly severity: 'warn' | 'error';
	readonly message: string;
}

export interface ProjectStructureSnapshot {
	readonly detectedLayout: ProjectDeploymentLayout | 'unknown';
	readonly configProjectDirRel?: string;
	readonly configSrcDirRel?: string;
	readonly configGitDirRel?: string;
	readonly configName?: string;
	readonly configHasGit?: boolean;
	readonly configOriginUrl?: string;
	readonly extensions: readonly DetectedProjectExtension[];
	readonly hints: readonly InlineValidationHint[];
}

export interface LayoutMigrationStep {
	readonly fromRel: string;
	readonly toRel: string;
	readonly kind: 'cfg' | 'ext';
	readonly name: string;
	readonly slug?: string;
}

export interface LayoutMigrationPlan {
	readonly steps: readonly LayoutMigrationStep[];
	readonly envUpdates: Readonly<Record<string, string>>;
	readonly conflicts: readonly string[];
}

const SKIP_SCAN_DIRS = new Set([
	'.git',
	'.agt',
	'.metadata',
	'.vscode',
	'node_modules',
	'out',
	'dist',
	'build',
	'docs',
	'target',
	'coverage',
	'oscript_modules',
	'reports',
	'sppr',
	'features',
	'tests',
]);

function toPosixRel(root: string, targetAbs: string): string {
	const rel = path.relative(path.resolve(root), path.resolve(targetAbs)).replace(/\\/g, '/');
	if (!rel || rel === '.') {
		return '.';
	}
	return rel.startsWith('./') || rel.startsWith('..') ? rel : `./${rel}`;
}

function normRelForCompare(value: string): string {
	return value
		.trim()
		.replace(/\\/g, '/')
		.replace(/^\.\//, '')
		.replace(/\/+$/, '')
		.toLowerCase();
}

function parseMdoHeader(mdoPath: string): {
	name: string;
	synonym: string;
	namePrefix: string;
	purpose: string;
	isExtension: boolean;
} {
	const fallbackName = path.basename(path.dirname(path.dirname(path.dirname(mdoPath))));
	try {
		const raw = fssync.readFileSync(mdoPath, 'utf8').slice(0, 16384);
		const nameMatch = /<name>([^<]+)<\/name>/.exec(raw);
		const synMatch = /<synonym>[\s\S]*?<value>([^<]+)<\/value>/.exec(raw);
		const prefixMatch = /<namePrefix>([^<]*)<\/namePrefix>/.exec(raw);
		const purposeMatch = /<configurationExtensionPurpose>([^<]*)<\/configurationExtensionPurpose>/.exec(raw);
		const isExtension = Boolean(
			purposeMatch ||
			prefixMatch ||
			/<objectBelonging>\s*Adopted\s*<\/objectBelonging>/i.test(raw)
		);
		const name = nameMatch?.[1]?.trim() || fallbackName;
		return {
			name,
			synonym: synMatch?.[1]?.trim() || name,
			namePrefix: prefixMatch?.[1]?.trim() || '',
			purpose: purposeMatch?.[1]?.trim() || '',
			isExtension,
		};
	} catch {
		return { name: fallbackName, synonym: fallbackName, namePrefix: '', purpose: '', isExtension: false };
	}
}

function readGitOriginFromDir(gitDir: string): string | undefined {
	const cfgPath = path.join(gitDir, '.git', 'config');
	if (!fssync.existsSync(cfgPath)) {
		return undefined;
	}
	try {
		const content = fssync.readFileSync(cfgPath, 'utf8');
		const originSection = /\[remote\s+"origin"\]([\s\S]*?)(?:\r?\n\[|$)/i.exec(content);
		if (!originSection) {
			return undefined;
		}
		const urlMatch = /^\s*url\s*=\s*(.+?)\s*$/m.exec(originSection[1]);
		return urlMatch?.[1]?.trim() || undefined;
	} catch {
		return undefined;
	}
}

function findNearestGitDir(root: string, startDir: string): { gitDirAbs: string; hasGit: boolean; originUrl?: string } {
	const rootResolved = path.resolve(root);
	let cur = path.resolve(startDir);
	while (true) {
		if (fssync.existsSync(path.join(cur, '.git'))) {
			return { gitDirAbs: cur, hasGit: true, originUrl: readGitOriginFromDir(cur) };
		}
		if (cur.toLowerCase() === rootResolved.toLowerCase()) {
			break;
		}
		const parent = path.dirname(cur);
		if (parent === cur) {
			break;
		}
		cur = parent;
	}
	return { gitDirAbs: rootResolved, hasGit: false };
}

function discoverConfigurationMdos(root: string, maxDepth = 4): string[] {
	const found: string[] = [];
	const walk = (dir: string, depth: number): void => {
		if (depth > maxDepth) {
			return;
		}
		const marker = path.join(dir, 'src', 'Configuration', 'Configuration.mdo');
		if (fssync.existsSync(marker)) {
			found.push(marker);
			return;
		}
		let entries: fssync.Dirent[];
		try {
			entries = fssync.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (!entry.isDirectory()) {
				continue;
			}
			if (entry.name.startsWith('.') || SKIP_SCAN_DIRS.has(entry.name.toLowerCase())) {
				continue;
			}
			walk(path.join(dir, entry.name), depth + 1);
		}
	};
	walk(path.resolve(root), 0);
	found.sort((a, b) => a.localeCompare(b, 'ru'));
	return found;
}

function normalizeIbToken(raw: string): string {
	return raw.trim().replace(/\s+/g, '').replace(/\\+/g, '\\').replace(/;+$/, '').toLowerCase();
}

/**
 * Формирует inline-подсказки и предупреждения для настроек проекта `.env`.
 */
export function collectEnvValidationHints(
	env: Readonly<Record<string, string>>,
	settings?: { readonly elementPath?: string }
): InlineValidationHint[] {
	const hints: InlineValidationHint[] = [];

	const prefix = (env.PROJECT_PREFIX ?? '').trim();
	if (prefix && !prefix.endsWith('_')) {
		hints.push({
			field: 'PROJECT_PREFIX',
			severity: 'warn',
			message: `Рекомендуется завершать префикс символом «_» (например, «${prefix}_»), иначе белая маска в .antigravityignore захватит типовые объекты.`,
		});
	}

	const execPath = (settings?.elementPath ?? env.ELEMENT_EXECUTOR_PATH ?? '').trim();
	if (/executor-x\.exe$/i.test(execPath)) {
		hints.push({
			field: 'ELEMENT_EXECUTOR_PATH',
			severity: 'warn',
			message: 'На Windows указывайте лаунчер executor.cmd из корня дистрибутива (а не bin\\executor-x.exe) — он задаёт обязательные параметры JVM и кодировку cp1251.',
		});
	}

	const allowedDbs = (env.RUNTIME_1C_ALLOWED_DBS ?? '').trim();
	if (allowedDbs.includes('\\\\')) {
		hints.push({
			field: 'RUNTIME_1C_ALLOWED_DBS',
			severity: 'warn',
			message: 'Используйте одинарный обратный слэш (например, 127.0.0.1\\DEMOAI27) — при записи в .env экранирование выполняется автоматически.',
		});
	}

	const syncIb = (env.SYNC_IB_CONNECTION ?? '').trim();
	const devIb = (env.DEV_IB_CONNECTION ?? '').trim();
	if (syncIb) {
		if (devIb && normalizeIbToken(syncIb) === normalizeIbToken(devIb)) {
			hints.push({
				field: 'SYNC_IB_CONNECTION',
				severity: 'error',
				message: 'SYNC_IB_CONNECTION совпадает с DEV_IB_CONNECTION! Для Хранилища 1С используйте отдельную сервисную базу (*-STR).',
			});
		} else if (!/-str(?:$|[;\s"\\])/i.test(syncIb)) {
			hints.push({
				field: 'SYNC_IB_CONNECTION',
				severity: 'warn',
				message: 'Для синхронизации с Хранилищем 1С рекомендуется отдельная сервисная база с суффиксом «-STR».',
			});
		}
	}

	const syncCfgEdt = (env.SYNC_CFG_EDT_DIR ?? '').trim();
	if (syncCfgEdt && /[\\/]src[\\/]?$/i.test(syncCfgEdt)) {
		hints.push({
			field: 'SYNC_CFG_EDT_DIR',
			severity: 'warn',
			message: 'Указывайте корень проекта EDT (где лежат .project и DT-INF/), БЕЗ «/src» на конце.',
		});
	}
	const syncExtEdt = (env.SYNC_EXT_EDT_DIR ?? '').trim();
	if (syncExtEdt && /[\\/]src[\\/]?$/i.test(syncExtEdt)) {
		hints.push({
			field: 'SYNC_EXT_EDT_DIR',
			severity: 'warn',
			message: 'Указывайте корень проекта EDT расширения (где лежат .project и DT-INF/), БЕЗ «/src» на конце.',
		});
	}

	return hints;
}

/**
 * Сканирует каталог проекта 1C:EDT и возвращает основную конфигурацию, все CFE-расширения,
 * фактически обнаруженную схему раскладки и inline-подсказки валидации.
 */
export function inspectProjectStructure(
	root: string,
	env: Readonly<Record<string, string>> = {},
	settings?: { readonly elementPath?: string }
): ProjectStructureSnapshot {
	const rootAbs = path.resolve(root);
	const mdos = fssync.existsSync(rootAbs) ? discoverConfigurationMdos(rootAbs) : [];
	const primaryEnvSrc = normRelForCompare(env.EDT_EXT_SRC ?? '');
	const usedSlugs = new Set<string>();

	let configProjectDirAbs: string | undefined;
	let configName: string | undefined;
	const extItems: DetectedProjectExtension[] = [];

	for (const mdoPath of mdos) {
		const srcDirAbs = path.dirname(path.dirname(mdoPath));
		const projectDirAbs = path.dirname(srcDirAbs);
		const info = parseMdoHeader(mdoPath);

		if (!info.isExtension && !configProjectDirAbs) {
			configProjectDirAbs = projectDirAbs;
			configName = info.name;
			continue;
		}
		if (!info.isExtension) {
			continue;
		}

		const relParts = path.relative(rootAbs, projectDirAbs).split(path.sep).filter(Boolean);
		const isInCfeGroup = relParts.length >= 3 && relParts[0].toLowerCase() === 'cfe';
		const slug = isInCfeGroup
			? (() => {
					const rawSlug = relParts[1].toLowerCase();
					usedSlugs.add(rawSlug);
					return rawSlug;
				})()
			: suggestExtensionSlug(info.name, usedSlugs);

		const projectDirRel = toPosixRel(rootAbs, projectDirAbs);
		const srcDirRel = toPosixRel(rootAbs, srcDirAbs);
		const gitProbe = findNearestGitDir(rootAbs, projectDirAbs);
		const defaultGitDirAbs = isInCfeGroup ? path.join(rootAbs, relParts[0], relParts[1]) : rootAbs;
		const gitDirRel = gitProbe.hasGit
			? toPosixRel(rootAbs, gitProbe.gitDirAbs)
			: toPosixRel(rootAbs, defaultGitDirAbs);

		extItems.push({
			name: info.name,
			synonym: info.synonym,
			namePrefix: info.namePrefix,
			purpose: info.purpose,
			projectDirRel,
			srcDirRel,
			gitDirRel,
			slug,
			hasGit: gitProbe.hasGit,
			...(gitProbe.originUrl ? { originUrl: gitProbe.originUrl } : {}),
			isPrimary: Boolean(primaryEnvSrc) && normRelForCompare(srcDirRel) === primaryEnvSrc,
		});
	}

	extItems.sort((a, b) => a.name.localeCompare(b.name, 'ru'));

	let detectedLayout: ProjectDeploymentLayout | 'unknown' = 'unknown';
	if (configProjectDirAbs) {
		const cfgRelParts = path.relative(rootAbs, configProjectDirAbs).split(path.sep).filter(Boolean);
		if (cfgRelParts[0]?.toLowerCase() === 'cfg' || extItems.some((e) => e.projectDirRel.startsWith('./cfe/'))) {
			detectedLayout = 'grouped';
		} else {
			detectedLayout = 'flat';
		}
	} else if (extItems.some((e) => e.projectDirRel.startsWith('./cfe/'))) {
		detectedLayout = 'grouped';
	} else if (extItems.length > 0) {
		detectedLayout = 'flat';
	}

	let configProjectDirRel: string | undefined;
	let configSrcDirRel: string | undefined;
	let configGitDirRel: string | undefined;
	let configHasGit = false;
	let configOriginUrl: string | undefined;
	if (configProjectDirAbs) {
		configProjectDirRel = toPosixRel(rootAbs, configProjectDirAbs);
		configSrcDirRel = toPosixRel(rootAbs, path.join(configProjectDirAbs, 'src'));
		const cfgGit = findNearestGitDir(rootAbs, configProjectDirAbs);
		const cfgRelParts = path.relative(rootAbs, configProjectDirAbs).split(path.sep).filter(Boolean);
		const defaultCfgGitAbs = cfgRelParts[0]?.toLowerCase() === 'cfg' ? path.join(rootAbs, cfgRelParts[0]) : rootAbs;
		configGitDirRel = cfgGit.hasGit ? toPosixRel(rootAbs, cfgGit.gitDirAbs) : toPosixRel(rootAbs, defaultCfgGitAbs);
		configHasGit = cfgGit.hasGit;
		configOriginUrl = cfgGit.originUrl;
	}

	return {
		detectedLayout,
		...(configProjectDirRel ? { configProjectDirRel } : {}),
		...(configSrcDirRel ? { configSrcDirRel } : {}),
		...(configGitDirRel ? { configGitDirRel } : {}),
		...(configName ? { configName } : {}),
		configHasGit,
		...(configOriginUrl ? { configOriginUrl } : {}),
		extensions: extItems,
		hints: collectEnvValidationHints(env, settings),
	};
}

/**
 * Строит план безопасного перевода плоской структуры (Схема А) в сгруппированную `cfg/` + `cfe/<slug>/` (Схема Б).
 */
export function planFlatToGroupedMigration(
	root: string,
	snapshot: ProjectStructureSnapshot
): LayoutMigrationPlan {
	const rootAbs = path.resolve(root);
	const steps: LayoutMigrationStep[] = [];
	const conflicts: string[] = [];
	const envUpdates: Record<string, string> = { PROJECT_LAYOUT: 'grouped' };

	if (snapshot.configProjectDirRel && !snapshot.configProjectDirRel.startsWith('./cfg/')) {
		const cfgFolderName = path.basename(path.resolve(rootAbs, snapshot.configProjectDirRel));
		const toRel = `./cfg/${cfgFolderName}`;
		const destAbs = path.resolve(rootAbs, toRel);
		if (fssync.existsSync(destAbs)) {
			conflicts.push(`Целевой каталог уже существует: ${toRel}`);
		}
		steps.push({
			fromRel: snapshot.configProjectDirRel,
			toRel,
			kind: 'cfg',
			name: snapshot.configName || cfgFolderName,
		});
		envUpdates.EDT_PROJECT_SRC = `${toRel}/src`;
		envUpdates.SYNC_CFG_GIT_DIR = './cfg';
		envUpdates.SYNC_CFG_EDT_DIR = toRel;
	}

	const usedSlugs = new Set<string>();
	for (const ext of snapshot.extensions) {
		if (ext.projectDirRel.startsWith('./cfe/')) {
			usedSlugs.add(ext.slug);
			continue;
		}
		const folderName = path.basename(path.resolve(rootAbs, ext.projectDirRel));
		const slug = suggestExtensionSlug(ext.name, usedSlugs);
		const toRel = `./cfe/${slug}/${folderName}`;
		const destAbs = path.resolve(rootAbs, toRel);
		if (fssync.existsSync(destAbs)) {
			conflicts.push(`Целевой каталог расширения уже существует: ${toRel}`);
		}
		steps.push({
			fromRel: ext.projectDirRel,
			toRel,
			kind: 'ext',
			name: ext.name,
			slug,
		});
		if (ext.isPrimary) {
			envUpdates.EDT_EXT_SRC = `${toRel}/src`;
			envUpdates.SYNC_EXT_GIT_DIR = `./cfe/${slug}`;
			envUpdates.SYNC_EXT_EDT_DIR = toRel;
			envUpdates.SYNC_REPO_EXT_NAME = ext.name;
		}
	}

	return { steps, envUpdates, conflicts };
}

/**
 * Выполняет миграцию каталогов проекта из Схемы А в Схему Б с полным откатом при ошибке
 * и обновлением путей в `.env` (пароли и сторонние ключи сохраняются).
 */
export async function executeFlatToGroupedMigration(
	root: string,
	plan: LayoutMigrationPlan
): Promise<{ ok: boolean; moved: number; error?: string }> {
	if (plan.conflicts.length > 0) {
		return { ok: false, moved: 0, error: plan.conflicts.join('; ') };
	}
	const rootAbs = path.resolve(root);
	const completed: LayoutMigrationStep[] = [];

	try {
		for (const step of plan.steps) {
			const fromAbs = path.resolve(rootAbs, step.fromRel);
			const toAbs = path.resolve(rootAbs, step.toRel);
			await fs.mkdir(path.dirname(toAbs), { recursive: true });
			await fs.rename(fromAbs, toAbs);
			completed.push(step);
		}
	} catch (err) {
		for (const step of [...completed].reverse()) {
			const fromAbs = path.resolve(rootAbs, step.fromRel);
			const toAbs = path.resolve(rootAbs, step.toRel);
			if (fssync.existsSync(toAbs) && !fssync.existsSync(fromAbs)) {
				await fs.rename(toAbs, fromAbs).catch(() => undefined);
			}
		}
		return {
			ok: false,
			moved: 0,
			error: `Ошибка переноса каталогов (выполнен откат): ${err instanceof Error ? err.message : String(err)}`,
		};
	}

	const envPath = path.join(rootAbs, '.env');
	const existing = fssync.existsSync(envPath) ? await fs.readFile(envPath, 'utf8') : '';
	await fs.writeFile(envPath, parseAndMergeDotEnv(existing, plan.envUpdates), 'utf8');

	return { ok: true, moved: completed.length };
}
