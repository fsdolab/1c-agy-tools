/**
 * Чистое ядро безопасного скрытия и удаления проектов 1С (без зависимости от `vscode`).
 *
 * Отвечает за:
 * - нормализацию и дедупликацию списка скрытых корней проектов (Windows/POSIX);
 * - добавление, удаление и проверку принадлежности пути к скрытым корням;
 * - защитную валидацию целевого каталога перед перемещением в корзину ОС
 *   (запрет корней ФС, домашнего каталога, системных директорий и предков открытых проектов).
 *
 * @module projects/projectRemovalCore
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface RemoveHiddenRootOptions {
	/** Remove entries strictly nested under any target root (default `false`). */
	readonly removeNested?: boolean;
}

export interface ValidateTrashTargetOptions {
	readonly workspaceFolderRoots?: readonly string[];
	readonly windowProjectRoots?: readonly string[];
	readonly currentProjectRoot?: string;
	/** Overridable for deterministic unit tests; defaults to `os.homedir()`. */
	readonly homeDir?: string;
	readonly protectedRoots?: readonly string[];
	/** Check `fs.statSync` existence & directory type (default `true`). */
	readonly checkExists?: boolean;
	/** Own configuration root of the same solution (not treated as an external/other open project). */
	readonly configRoot?: string;
	/** Own nested child roots (CFE, EPF/ERF) of the same solution; strictly under `solutionRoot` but owned by it. */
	readonly ownedChildRoots?: readonly string[];
}

export type TrashTargetRejectionReason =
	| 'empty'
	| 'not_absolute'
	| 'filesystem_root'
	| 'home_directory'
	| 'ancestor_of_home'
	| 'protected_path'
	| 'ancestor_of_workspace_root'
	| 'ancestor_of_other_project'
	| 'not_found'
	| 'not_directory';

export interface ValidateTrashTargetResult {
	readonly ok: boolean;
	readonly normalizedRoot?: string;
	readonly reason?: TrashTargetRejectionReason;
	readonly message?: string;
}

const POSIX_SYSTEM_ROOTS = ['/System', '/usr', '/etc', '/var', '/bin'] as const;

export function normalizeHiddenRoot(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		return '';
	}
	if (process.platform === 'win32') {
		if (/^[a-zA-Z]:$/.test(trimmed)) {
			return `${trimmed[0].toLowerCase()}:\\`;
		}
		const resolved = path.resolve(trimmed);
		return resolved.replace(/^[A-Z](?=:)/, (drive) => drive.toLowerCase());
	}
	if (/^\/+$/.test(trimmed)) {
		return '/';
	}
	return path.resolve(trimmed);
}

export function hiddenRootKey(raw: string): string {
	const normalized = normalizeHiddenRoot(raw);
	if (!normalized) {
		return '';
	}
	return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function normalizeHiddenRoots(roots: readonly string[] | undefined): string[] {
	if (!roots || roots.length === 0) {
		return [];
	}
	const seen = new Set<string>();
	const result: string[] = [];
	for (const raw of roots) {
		if (typeof raw !== 'string') {
			continue;
		}
		const normalized = normalizeHiddenRoot(raw);
		if (!normalized) {
			continue;
		}
		const key = hiddenRootKey(normalized);
		if (!seen.has(key)) {
			seen.add(key);
			result.push(normalized);
		}
	}
	return result;
}

export function addHiddenRoot(roots: readonly string[] | undefined, ...toAdd: readonly string[]): string[] {
	return normalizeHiddenRoots([...(roots ?? []), ...toAdd]);
}

function sameNormalizedPath(left: string, right: string): boolean {
	const leftKey = hiddenRootKey(left);
	const rightKey = hiddenRootKey(right);
	return leftKey.length > 0 && leftKey === rightKey;
}

function isSameOrUnder(candidate: string, ancestor: string): boolean {
	const candNorm = normalizeHiddenRoot(candidate);
	const ancNorm = normalizeHiddenRoot(ancestor);
	if (!candNorm || !ancNorm) {
		return false;
	}
	const rel = path.relative(ancNorm, candNorm);
	if (rel === '') {
		return true;
	}
	return !/^\.\.(?:[\\/]|$)/.test(rel) && !path.isAbsolute(rel);
}

function isStrictlyUnder(candidate: string, ancestor: string): boolean {
	return !sameNormalizedPath(candidate, ancestor) && isSameOrUnder(candidate, ancestor);
}

export function removeHiddenRoot(
	roots: readonly string[] | undefined,
	targets: string | readonly string[],
	options?: RemoveHiddenRootOptions
): string[] {
	const current = normalizeHiddenRoots(roots);
	const targetList = normalizeHiddenRoots(typeof targets === 'string' ? [targets] : targets);
	if (targetList.length === 0) {
		return current;
	}
	const targetKeys = new Set(targetList.map((target) => hiddenRootKey(target)));
	const removeNested = options?.removeNested === true;
	return current.filter((entry) => {
		if (targetKeys.has(hiddenRootKey(entry))) {
			return false;
		}
		if (removeNested && targetList.some((target) => isSameOrUnder(entry, target))) {
			return false;
		}
		return true;
	});
}

export function isHiddenRoot(candidate: string, hiddenRoots: readonly string[] | undefined): boolean {
	const candidateKey = hiddenRootKey(candidate);
	if (!candidateKey || !hiddenRoots || hiddenRoots.length === 0) {
		return false;
	}
	return hiddenRoots.some((root) => hiddenRootKey(root) === candidateKey);
}

function collectSystemProtectedRoots(): string[] {
	if (process.platform === 'win32') {
		const candidates = [process.env.SystemRoot, process.env.WINDIR].filter(
			(value): value is string => typeof value === 'string' && value.trim().length > 0
		);
		return normalizeHiddenRoots(candidates);
	}
	return normalizeHiddenRoots(POSIX_SYSTEM_ROOTS);
}

function isFilesystemRoot(trimmed: string, normalized: string): boolean {
	if (/^\/+$/.test(trimmed) || /^\\+$/.test(trimmed) || /^[a-zA-Z]:[\\/]*$/.test(trimmed)) {
		return true;
	}
	const parsedRoot = path.parse(normalized).root.replace(/[\\/]+$/, '');
	const stripped = normalized.replace(/[\\/]+$/, '');
	if (stripped.length === 0) {
		return true;
	}
	return process.platform === 'win32'
		? stripped.toLowerCase() === parsedRoot.toLowerCase()
		: stripped === parsedRoot;
}

export function validateProjectTrashTarget(
	solutionRoot: string,
	options?: ValidateTrashTargetOptions
): ValidateTrashTargetResult {
	// 1. empty
	if (typeof solutionRoot !== 'string' || solutionRoot.trim().length === 0) {
		return {
			ok: false,
			reason: 'empty',
			message: 'Путь к каталогу проекта не указан.',
		};
	}

	const trimmed = solutionRoot.trim();

	// 2. not_absolute (включая drive-relative вида 'C:foo')
	const isWindowsDriveRelative = /^[a-zA-Z]:[^\\/]/.test(trimmed);
	const isWindowsDriveRoot = /^[a-zA-Z]:[\\/]*$/.test(trimmed);
	if (isWindowsDriveRelative || (!isWindowsDriveRoot && !path.isAbsolute(trimmed))) {
		return {
			ok: false,
			reason: 'not_absolute',
			message: `Путь к каталогу должен быть абсолютным: ${trimmed}`,
		};
	}

	const normalized = normalizeHiddenRoot(trimmed);

	// 3. filesystem_root
	if (isFilesystemRoot(trimmed, normalized)) {
		return {
			ok: false,
			normalizedRoot: normalized,
			reason: 'filesystem_root',
			message: `Удаление корневого каталога файловой системы запрещено: ${normalized}`,
		};
	}

	// 4. home_directory / ancestor_of_home
	const rawHome = options?.homeDir ?? os.homedir();
	const home = rawHome ? normalizeHiddenRoot(rawHome) : '';
	if (home) {
		if (sameNormalizedPath(normalized, home)) {
			return {
				ok: false,
				normalizedRoot: normalized,
				reason: 'home_directory',
				message: `Удаление домашнего каталога пользователя запрещено: ${normalized}`,
			};
		}
		if (isStrictlyUnder(home, normalized)) {
			return {
				ok: false,
				normalizedRoot: normalized,
				reason: 'ancestor_of_home',
				message: `Удаление родительского каталога домашней директории запрещено: ${normalized}`,
			};
		}
	}

	// 5. protected_path (пользовательские protectedRoots и системные корни ОС)
	const allProtected = normalizeHiddenRoots([
		...(options?.protectedRoots ?? []),
		...collectSystemProtectedRoots(),
	]);
	for (const protectedRoot of allProtected) {
		if (sameNormalizedPath(normalized, protectedRoot) || isStrictlyUnder(protectedRoot, normalized)) {
			return {
				ok: false,
				normalizedRoot: normalized,
				reason: 'protected_path',
				message: `Удаление защищённого или системного каталога запрещено: ${normalized}`,
			};
		}
	}

	// Собственные вложенные корни того же решения (строго ниже solutionRoot)
	const owned = normalizeHiddenRoots([options?.configRoot ?? '', ...(options?.ownedChildRoots ?? [])]).filter((o) =>
		isStrictlyUnder(o, normalized)
	);

	// 6. ancestor_of_workspace_root
	for (const rawWorkspaceFolder of options?.workspaceFolderRoots ?? []) {
		const wf = normalizeHiddenRoot(rawWorkspaceFolder);
		if (!wf) {
			continue;
		}
		if (isStrictlyUnder(wf, normalized) && !owned.some((o) => isSameOrUnder(wf, o))) {
			return {
				ok: false,
				normalizedRoot: normalized,
				reason: 'ancestor_of_workspace_root',
				message: `Каталог содержит открытую папку рабочей области и не может быть удалён: ${normalized}`,
			};
		}
	}

	// 7. ancestor_of_other_project
	const otherProjects = [
		...(options?.windowProjectRoots ?? []),
		...(options?.currentProjectRoot ? [options.currentProjectRoot] : []),
	];
	for (const rawProject of otherProjects) {
		const proj = normalizeHiddenRoot(rawProject);
		if (!proj) {
			continue;
		}
		if (isStrictlyUnder(proj, normalized) && !owned.some((o) => isSameOrUnder(proj, o))) {
			return {
				ok: false,
				normalizedRoot: normalized,
				reason: 'ancestor_of_other_project',
				message: `Каталог содержит другой открытый проект и не может быть удалён: ${normalized}`,
			};
		}
	}

	// 8. not_found / not_directory
	if (options?.checkExists !== false) {
		let stat: fs.Stats;
		try {
			stat = fs.statSync(normalized);
		} catch {
			return {
				ok: false,
				normalizedRoot: normalized,
				reason: 'not_found',
				message: `Каталог не найден на диске: ${normalized}`,
			};
		}
		if (!stat.isDirectory()) {
			return {
				ok: false,
				normalizedRoot: normalized,
				reason: 'not_directory',
				message: `Указанный путь не является каталогом: ${normalized}`,
			};
		}
	}

	return {
		ok: true,
		normalizedRoot: normalized,
	};
}

export type TrashDeleteErrorKind =
	| 'aborted_or_shell_limit'
	| 'locked_or_busy'
	| 'permission_denied'
	| 'long_path'
	| 'unknown';

export interface TrashDeleteDiagnosis {
	readonly kind: TrashDeleteErrorKind;
	readonly reasonRu: string;
	readonly hintRu: string;
	readonly recommendPermanentDelete: boolean;
}

/**
 * Классифицирует ошибку перемещения каталога в корзину ОС (Windows Shell / POSIX)
 * и формирует понятную диагностику на русском языке.
 */
export function classifyTrashDeleteError(errorMessage: string): TrashDeleteDiagnosis {
	const raw = (errorMessage ?? '').trim();
	const lower = raw.toLowerCase();

	if (
		lower.includes('enametoolong') ||
		lower.includes('path too long') ||
		lower.includes('too long') ||
		/\b260\b/.test(lower)
	) {
		return {
			kind: 'long_path',
			reasonRu: 'превышен лимит длины пути для корзины ОС (260 символов в Windows Shell)',
			hintRu: 'Используйте удаление без корзины или удалите каталог в Проводнике.',
			recommendPermanentDelete: true,
		};
	}

	if (
		lower.includes('operation was aborted') ||
		lower.includes('shfileoperation') ||
		lower.includes('recycle bin') ||
		lower.includes('корзин')
	) {
		return {
			kind: 'aborted_or_shell_limit',
			reasonRu: 'операция корзины Windows Shell была прервана',
			hintRu: 'Обычно это происходит из-за заблокированных файлов (.metadata/.lock), путей длиннее 260 символов или отключённой корзины на диске.',
			recommendPermanentDelete: true,
		};
	}

	if (
		lower.includes('ebusy') ||
		lower.includes('locked') ||
		lower.includes('being used by another process') ||
		lower.includes('sharing violation') ||
		lower.includes('resource busy')
	) {
		return {
			kind: 'locked_or_busy',
			reasonRu: 'файлы каталога заняты другим процессом',
			hintRu: 'Закройте 1C:EDT / окна с этим проектом и повторите попытку или скройте проект из списка.',
			recommendPermanentDelete: false,
		};
	}

	if (
		lower.includes('eperm') ||
		lower.includes('eacces') ||
		lower.includes('access is denied') ||
		lower.includes('permission denied')
	) {
		return {
			kind: 'permission_denied',
			reasonRu: 'недостаточно прав доступа к каталогу или его файлам',
			hintRu: 'Проверьте права доступа к папке или откройте её в Проводнике.',
			recommendPermanentDelete: false,
		};
	}

	return {
		kind: 'unknown',
		reasonRu: raw || 'неизвестная ошибка файловой системы',
		hintRu: 'Можно повторить попытку, удалить каталог без корзины или скрыть проект из списка.',
		recommendPermanentDelete: true,
	};
}
