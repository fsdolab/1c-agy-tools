/**
 * Pure Node разрешение корня решения (`solutionRoot`) для Навигатора метаданных 1C:EDT.
 *
 * ВАЖНО: модуль НЕ должен импортировать `vscode` ни прямо, ни косвенно.
 *
 * @module metadataSolutionRoot
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';
import { directoryKey, readEdtProjectMetadata } from '../../shared/workspace/layoutScanner';
import {
	discoverEdtExternalFoldersAsync,
	discoverEdtSourcesAsync,
	readMdoHeaderAsync,
} from './edtFastScanner';

const DEEP_COMPETING_SKIP_DIRS = new Set([
	'cfe',
	'src',
	'DT-INF',
	'node_modules',
	'oscript_modules',
	'Ext',
	'out',
	'build',
	'dist',
	'target',
	'coverage',
	'backups',
	'articles',
	'SRC',
	'docs',
	'knowledge_base',
	'reports',
	'bin',
]);

async function pathExistsAsync(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
	}
}

async function isDirectoryAsync(targetPath: string): Promise<boolean> {
	try {
		const st = await fs.stat(targetPath);
		return st.isDirectory();
	} catch {
		return false;
	}
}

async function findDirectConfigMdoAsync(dir: string): Promise<string | undefined> {
	const underSrc = path.join(dir, 'src', 'Configuration', 'Configuration.mdo');
	if (await pathExistsAsync(underSrc)) {
		return underSrc;
	}
	const direct = path.join(dir, 'Configuration', 'Configuration.mdo');
	if (await pathExistsAsync(direct)) {
		return direct;
	}
	return undefined;
}

async function isEdtExtensionProjectAsync(dir: string, cfgMdoPath: string): Promise<boolean> {
	const [header, edtMeta] = await Promise.all([
		readMdoHeaderAsync(cfgMdoPath),
		readEdtProjectMetadata(dir),
	]);
	if (header.objectBelonging === 'Adopted') {
		return true;
	}
	if (edtMeta?.baseProject) {
		return true;
	}
	if (edtMeta && edtMeta.natures.includes('extension') && !edtMeta.natures.includes('configuration')) {
		return true;
	}
	return false;
}

async function hasCompetingDeepMainConfigAsync(candidateRoot: string, ownMainDir: string): Promise<boolean> {
	const ownKey = directoryKey(ownMainDir);

	const walk = async (dir: string, depth: number): Promise<boolean> => {
		if (depth > 3) {
			return false;
		}
		let entries: import('node:fs').Dirent[];
		try {
			entries = await fs.readdir(dir, { withFileTypes: true });
		} catch {
			return false;
		}
		for (const entry of entries) {
			if (!entry.isDirectory() || entry.name.startsWith('.') || DEEP_COMPETING_SKIP_DIRS.has(entry.name)) {
				continue;
			}
			const subDir = path.join(dir, entry.name);
			if (directoryKey(subDir) === ownKey) {
				continue;
			}
			const cfgMdo = await findDirectConfigMdoAsync(subDir);
			if (cfgMdo) {
				const isExt = await isEdtExtensionProjectAsync(subDir, cfgMdo);
				if (!isExt) {
					return true;
				}
				continue;
			}
			if (depth < 3 && (await walk(subDir, depth + 1))) {
				return true;
			}
		}
		return false;
	};

	return walk(candidateRoot, 1);
}

/**
 * Сегментно-безопасная проверка вложенности пути (`candidate` равен `ancestor` или лежит внутри него).
 * На Windows нечувствительна к регистру, не путает `..weirdName` с выходом вверх по дереву.
 */
export function isSameOrUnderSolutionPath(candidate: string, ancestor: string): boolean {
	if (!candidate || !ancestor) {
		return false;
	}
	const rel = path.relative(path.resolve(ancestor), path.resolve(candidate));
	if (rel === '') {
		return true;
	}
	return !/^\.\.(?:[\\/]|$)/.test(rel) && !path.isAbsolute(rel);
}

/**
 * Поднимает корень сканирования метаданных от вложенной основной конфигурации (`configRoot`)
 * к родительскому решению (`solutionRoot`), если там ровно одна эта основная конфигурация,
 * есть соседние CFE-расширения и/или внешние обработки/отчёты (`EPF`/`ERF`) и имеются явные
 * структурные признаки контейнера решения.
 *
 * Если выбран сам CFE, контейнер с конкурирующими основными конфигурациями или обычный каталог
 * без признаков решения — возвращает исходный `abs` без подъёма.
 */
export async function resolveMetadataSolutionRoot(
	projectRoot: string,
	workspaceFolders?: readonly string[]
): Promise<string> {
	void workspaceFolders;
	const abs = path.normalize(path.resolve(projectRoot));

	const cfgMdo = await findDirectConfigMdoAsync(abs);
	if (!cfgMdo) {
		return abs;
	}
	if (await isEdtExtensionProjectAsync(abs, cfgMdo)) {
		return abs;
	}

	const candidates: string[] = [];
	const parent1 = path.dirname(abs);
	if (parent1 !== abs) {
		candidates.push(parent1);
		const parent2 = path.dirname(parent1);
		if (parent2 !== parent1 && parent2 !== abs) {
			candidates.push(parent2);
		}
	}

	const absKey = directoryKey(abs);
	let absMainMetadataLoaded = false;
	let absProjectNameLower = '';
	const absBaseNameLower = path.basename(abs).toLowerCase();

	for (const candidate of candidates) {
		if (await findDirectConfigMdoAsync(candidate)) {
			continue;
		}
		const [sources, externals] = await Promise.all([
			discoverEdtSourcesAsync(candidate),
			discoverEdtExternalFoldersAsync(candidate),
		]);
		const mains = sources.filter((s) => s.kind === 'main');
		if (mains.length > 1) {
			return abs;
		}
		if (mains.length !== 1 || directoryKey(mains[0].projectDir) !== absKey) {
			continue;
		}
		if (await hasCompetingDeepMainConfigAsync(candidate, abs)) {
			return abs;
		}

		const extensions = sources.filter((s) => s.kind === 'extension');
		const hasExtras = extensions.length > 0 || externals.length > 0;
		if (!hasExtras) {
			continue;
		}

		const [hasEdtWorkspace, hasAgyLinks, hasDotEnv, hasCfeDir] = await Promise.all([
			isDirectoryAsync(path.join(candidate, '.metadata')),
			pathExistsAsync(path.join(candidate, AGT_INFOBASE_LINKS_REL_PATH)),
			pathExistsAsync(path.join(candidate, '.env')),
			isDirectoryAsync(path.join(candidate, 'cfe')),
		]);

		const isParent2 = directoryKey(candidate) !== directoryKey(parent1);
		const hasCfgConvention = (isParent2 && path.basename(parent1).toLowerCase() === 'cfg') || hasCfeDir;

		let hasMatchingBaseProject = false;
		if (!hasEdtWorkspace && !hasAgyLinks && !hasDotEnv && !hasCfgConvention && extensions.length > 0) {
			if (!absMainMetadataLoaded) {
				absMainMetadataLoaded = true;
				const absMeta = await readEdtProjectMetadata(abs);
				absProjectNameLower = absMeta?.projectName?.toLowerCase() ?? '';
			}
			const mainLabelLower = mains[0].label.toLowerCase();
			const absHeader = await readMdoHeaderAsync(cfgMdo);
			const absHeaderNameLower = absHeader.name.toLowerCase();
			const extMetas = await Promise.all(extensions.map((ext) => readEdtProjectMetadata(ext.projectDir)));
			hasMatchingBaseProject = extMetas.some((meta) => {
				const base = meta?.baseProject?.trim().toLowerCase();
				if (!base) {
					return false;
				}
				return (
					base === absBaseNameLower ||
					(absProjectNameLower !== '' && base === absProjectNameLower) ||
					(mainLabelLower !== '' && base === mainLabelLower) ||
					(absHeaderNameLower !== '' && base === absHeaderNameLower)
				);
			});
		}

		if (hasEdtWorkspace || hasAgyLinks || hasDotEnv || hasCfgConvention || hasMatchingBaseProject) {
			return path.normalize(candidate);
		}
	}

	return abs;
}
