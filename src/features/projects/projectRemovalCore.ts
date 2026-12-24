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
import { fileURLToPath } from 'node:url';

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

/**
 * Ищет ближайший корень рабочей области 1C:EDT (содержит `.metadata/` и НЕ содержит `.project`),
 * проверяя сначала `hintRoot`, а затем родителей `projectDir` (до 5 уровней вверх — покрывает Схему Б `cfe/<slug>/<Проект>`).
 */
export function findEdtWorkspaceRootForProject(
	projectDir: string,
	hintRoot?: string
): string | undefined {
	const isValidWs = (dir: string): boolean => {
		try {
			const resolved = path.resolve(dir);
			const metaDir = path.join(resolved, '.metadata');
			return (
				fs.existsSync(metaDir) &&
				fs.statSync(metaDir).isDirectory() &&
				!fs.existsSync(path.join(resolved, '.project'))
			);
		} catch {
			return false;
		}
	};

	if (hintRoot?.trim() && isValidWs(hintRoot)) {
		return path.resolve(hintRoot);
	}
	if (!projectDir?.trim()) {
		return undefined;
	}
	let current = path.resolve(projectDir);
	for (let depth = 0; depth < 5; depth += 1) {
		const parent = path.dirname(current);
		if (parent === current) {
			break;
		}
		if (isValidWs(parent)) {
			return parent;
		}
		current = parent;
	}
	return undefined;
}

/**
 * Возвращает безопасный путь к каталогу регистрации проекта внутри `.metadata/.plugins/org.eclipse.core.resources/.projects/`.
 */
export function resolveEdtExtensionMetadataRegistrationDir(
	workspaceDir: string,
	projectName: string
): string | undefined {
	const ws = workspaceDir?.trim();
	const name = projectName?.trim();
	if (!ws || !name || name === '.' || name === '..' || name.includes('..') || /[\\/]/.test(name)) {
		return undefined;
	}
	if (/[\x00-\x1f<>:"|?*]/.test(name)) {
		return undefined;
	}
	const projectsDir = path.join(
		path.resolve(ws),
		'.metadata',
		'.plugins',
		'org.eclipse.core.resources',
		'.projects'
	);
	const resolved = path.resolve(projectsDir, name);
	if (path.dirname(resolved) !== projectsDir || path.basename(resolved) !== name) {
		return undefined;
	}
	return resolved;
}

/**
 * Для раскладки Схемы Б (`<solutionRoot>/cfe/<slug>/<ExtProject>`) возвращает `<solutionRoot>/cfe/<slug>`,
 * если после удаления расширения этот каталог `<slug>` существует и полностью пуст.
 */
export function resolveEmptySchemeBSlugParent(
	extDir: string,
	solutionRoot: string
): string | undefined {
	if (!extDir?.trim() || !solutionRoot?.trim()) {
		return undefined;
	}
	const slugDir = path.dirname(path.resolve(extDir));
	const cfeDir = path.dirname(slugDir);
	const solDir = path.dirname(cfeDir);
	if (
		path.basename(cfeDir).toLowerCase() !== 'cfe' ||
		!sameNormalizedPath(solDir, solutionRoot)
	) {
		return undefined;
	}
	try {
		if (!fs.existsSync(slugDir) || !fs.statSync(slugDir).isDirectory()) {
			return undefined;
		}
		return fs.readdirSync(slugDir).length === 0 ? slugDir : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Проверяет безопасность удаления дочернего расширения CFE внутри решения:
 * путь обязан быть абсолютным, строго вложенным в `solutionRoot`, не совпадать
 * с `solutionRoot`/`configRoot` и проходить базовую валидацию `validateProjectTrashTarget`.
 */
export function validateExtensionRemovalTarget(input: {
	readonly extRoot: string;
	readonly solutionRoot: string;
	readonly configRoot?: string;
	readonly checkExists?: boolean;
}): ValidateTrashTargetResult {
	const base = validateProjectTrashTarget(input.extRoot, {
		checkExists: input.checkExists,
	});
	if (!base.ok || !base.normalizedRoot) {
		return base;
	}
	const sol = input.solutionRoot?.trim();
	if (!sol || !isStrictlyUnder(base.normalizedRoot, sol)) {
		return {
			ok: false,
			normalizedRoot: base.normalizedRoot,
			reason: 'protected_path',
			message: `Расширение «${base.normalizedRoot}» должно находиться строго внутри каталога решения «${sol || ''}».`,
		};
	}
	if (input.configRoot?.trim() && sameNormalizedPath(base.normalizedRoot, input.configRoot)) {
		return {
			ok: false,
			normalizedRoot: base.normalizedRoot,
			reason: 'protected_path',
			message: `Нельзя удалить каталог основной конфигурации как расширение: ${base.normalizedRoot}`,
		};
	}
	return base;
}

const ECLIPSE_LOCATION_BEGIN_CHUNK = Buffer.from([
	0x40, 0xb1, 0x8b, 0x81, 0x23, 0xbc, 0x00, 0x14, 0x1a, 0x25, 0x96, 0xe7, 0xa3, 0x93, 0xbe, 0x1e,
]);
const ECLIPSE_LOCATION_END_CHUNK = Buffer.from([
	0xc0, 0x58, 0xfb, 0xf3, 0x23, 0xbc, 0x00, 0x14, 0x1a, 0x51, 0xf3, 0x8c, 0x7b, 0xbb, 0x77, 0xc6,
]);

function escapeXmlText(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

/**
 * Разбирает бинарный файл Eclipse `.location` (`SafeChunkyInputStream` + `DataInputStream.readUTF()`).
 * Возвращает путь к каталогу проекта или `undefined`, если путь совпадает с расположением по умолчанию в workspace
 * или файл повреждён / пуст.
 */
export function parseEclipseDotLocation(buffer: Buffer): string | undefined {
	if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
		return undefined;
	}
	const firstBegin = buffer.indexOf(ECLIPSE_LOCATION_BEGIN_CHUNK);
	if (firstBegin === -1) {
		return undefined;
	}
	const payloadSearchStart = firstBegin + ECLIPSE_LOCATION_BEGIN_CHUNK.length;
	const endIdx = buffer.indexOf(ECLIPSE_LOCATION_END_CHUNK, payloadSearchStart);
	const payloadEnd = endIdx !== -1 ? endIdx : buffer.length;

	// SafeChunkyInputStream.refineChunk: если перед END_CHUNK несколько BEGIN_CHUNK, берём последний.
	let lastBegin = firstBegin;
	let probe = buffer.indexOf(ECLIPSE_LOCATION_BEGIN_CHUNK, payloadSearchStart);
	while (probe !== -1 && probe + ECLIPSE_LOCATION_BEGIN_CHUNK.length <= payloadEnd) {
		lastBegin = probe;
		probe = buffer.indexOf(ECLIPSE_LOCATION_BEGIN_CHUNK, probe + ECLIPSE_LOCATION_BEGIN_CHUNK.length);
	}

	const payload = buffer.subarray(lastBegin + ECLIPSE_LOCATION_BEGIN_CHUNK.length, payloadEnd);
	if (payload.length < 2) {
		return undefined;
	}
	const utfLen = payload.readUInt16BE(0);
	if (utfLen === 0) {
		return undefined;
	}
	if (2 + utfLen > payload.length) {
		return undefined;
	}
	const raw = payload.subarray(2, 2 + utfLen).toString('utf8').trim();
	if (!raw) {
		return undefined;
	}
	if (raw.startsWith('URI//')) {
		const uriText = raw.slice('URI//'.length).trim();
		if (!uriText || !/^file:/i.test(uriText)) {
			return undefined;
		}
		const normalized = uriText.replace(/^file:\/([A-Za-z]:\/)/i, 'file:///$1');
		try {
			if (process.platform === 'win32' && !/^file:\/\/\/[A-Za-z]:[\\/]/i.test(normalized)) {
				const parsedUrl = new URL(normalized);
				const decoded = decodeURIComponent(parsedUrl.pathname);
				return decoded.length > 0 ? decoded : undefined;
			}
			const converted = fileURLToPath(normalized);
			return converted.length > 0 ? converted : undefined;
		} catch {
			return undefined;
		}
	}
	return raw;
}

/**
 * Определяет зарегистрированный путь проекта в Eclipse `.metadata/` (из `.location` / `.location.bak`),
 * либо возвращает `<workspaceDir>/<projectName>`, если `.location` отсутствует или указывает на путь по умолчанию.
 */
export function resolveRegisteredEdtProjectLocation(workspaceDir: string, projectName: string): string {
	const fallback = path.join(path.resolve(workspaceDir), projectName);
	const regDir = resolveEdtExtensionMetadataRegistrationDir(workspaceDir, projectName);
	if (!regDir) {
		return fallback;
	}
	for (const fileName of ['.location', '.location.bak']) {
		const locFile = path.join(regDir, fileName);
		try {
			if (!fs.existsSync(locFile)) {
				continue;
			}
			const parsed = parseEclipseDotLocation(fs.readFileSync(locFile));
			if (parsed) {
				return path.resolve(parsed);
			}
		} catch {
			// Пробуем следующий кандидат / fallback
		}
	}
	return fallback;
}

/**
 * Распознаёт ошибку `1cedtcli -command delete`, когда проект в Eclipse помечен как закрытый / не запущенный.
 */
export function isClosedEdtProjectDeleteError(output: string): boolean {
	const text = output ?? '';
	return (
		/не\s+открыт/i.test(text) ||
		/is\s+not\s+open/i.test(text) ||
		/not\s+correctly\s+started/i.test(text) ||
		/проект.+не\s+открыт/i.test(text)
	);
}

/**
 * Распознаёт сообщение `1cedtcli` об отсутствии проекта в рабочей области.
 */
export function isEdtProjectMissingError(output: string): boolean {
	const lower = (output ?? '').toLowerCase();
	return (
		lower.includes('does not exist') ||
		lower.includes('not found') ||
		lower.includes('не найдено проекта') ||
		lower.includes('не существует')
	);
}

export interface MinimalEdtProjectStubOptions {
	readonly targetDir: string;
	readonly workspaceDir: string;
	readonly projectName: string;
	readonly runtimeVersion?: string;
}

export interface MinimalEdtProjectStubResult {
	readonly created: boolean;
	readonly cleanup: () => Promise<void>;
}

function buildMinimalStubDotProject(projectName: string): string {
	const escaped = escapeXmlText(projectName);
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<projectDescription>',
		`\t<name>${escaped}</name>`,
		'\t<comment></comment>',
		'\t<projects></projects>',
		'\t<buildSpec>',
		'\t\t<buildCommand>',
		'\t\t\t<name>org.eclipse.xtext.ui.shared.xtextBuilder</name>',
		'\t\t\t<arguments></arguments>',
		'\t\t</buildCommand>',
		'\t</buildSpec>',
		'\t<natures>',
		'\t\t<nature>com._1c.g5.v8.dt.core.V8ConfigurationNature</nature>',
		'\t\t<nature>org.eclipse.xtext.ui.shared.xtextNature</nature>',
		'\t</natures>',
		'</projectDescription>',
		'',
	].join('\n');
}

function buildMinimalStubManifest(runtimeVersion?: string): string {
	const version = runtimeVersion?.trim() || '8.3.27';
	return `Manifest-Version: 1.0\nRuntime-Version: ${version}\n`;
}

const MINIMAL_STUB_CONFIGURATION_MDO = [
	'<?xml version="1.0" encoding="UTF-8"?>',
	'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="00000000-0000-0000-0000-000000000001">',
	'  <name>StubConfiguration</name>',
	'  <containedObjects classId="9cd510cd-abfc-11d4-9434-004095e12fc7" objectId="00000000-0000-0000-0000-000000000002"/>',
	'  <containedObjects classId="9fcd25a0-4822-11d4-9414-008048da11f9" objectId="00000000-0000-0000-0000-000000000003"/>',
	'  <containedObjects classId="e3687481-0a87-462c-a166-9f34594f9bba" objectId="00000000-0000-0000-0000-000000000004"/>',
	'  <containedObjects classId="9de14907-ec23-4a07-96f0-85521cb6b53b" objectId="00000000-0000-0000-0000-000000000005"/>',
	'  <containedObjects classId="51f2d5d8-ea4d-4064-8892-82951750031e" objectId="00000000-0000-0000-0000-000000000006"/>',
	'  <containedObjects classId="e68182ea-4237-4383-967f-90c1e3370bc7" objectId="00000000-0000-0000-0000-000000000007"/>',
	'  <containedObjects classId="fb282519-d103-4dd3-bc12-cb271d631dfc" objectId="00000000-0000-0000-0000-000000000008"/>',
	'  <scriptVariant>Russian</scriptVariant>',
	'</mdclass:Configuration>',
	'',
].join('\n');

/**
 * Создаёт минимальную автономную заглушку проекта EDT (без `Base-Project`), чтобы штатный `1cedtcli`
 * смог открыть и чисто удалить закрытый/осиротевший проект из `.metadata/` и `.root/*.tree`.
 * Никогда не перезаписывает существующие файлы и удаляет только созданные собой файлы и каталоги.
 */
export async function materializeMinimalEdtProjectStub(
	options: MinimalEdtProjectStubOptions
): Promise<MinimalEdtProjectStubResult> {
	const noopCleanup = async (): Promise<void> => undefined;
	const rawTarget = options.targetDir?.trim() ?? '';
	const rawWorkspace = options.workspaceDir?.trim() ?? '';
	const projectName = options.projectName?.trim() ?? '';
	if (!rawTarget || !rawWorkspace || !projectName) {
		return { created: false, cleanup: noopCleanup };
	}
	const targetDir = path.resolve(rawTarget);
	const workspaceDir = path.resolve(rawWorkspace);
	if (isFilesystemRoot(rawTarget, normalizeHiddenRoot(targetDir))) {
		return { created: false, cleanup: noopCleanup };
	}
	// Запрет создания заглушки в самом workspace или в его родительских каталогах
	if (isSameOrUnder(workspaceDir, targetDir)) {
		return { created: false, cleanup: noopCleanup };
	}

	const createdRootDir = !fs.existsSync(targetDir);
	const createdDirs: string[] = [];
	const createdFiles: string[] = [];

	const ensureDir = async (dirPath: string): Promise<void> => {
		if (fs.existsSync(dirPath)) {
			return;
		}
		const missingAncestors: string[] = [];
		let cur = path.resolve(dirPath);
		while (!fs.existsSync(cur)) {
			missingAncestors.push(cur);
			const parent = path.dirname(cur);
			if (parent === cur) {
				break;
			}
			cur = parent;
		}
		await fs.promises.mkdir(dirPath, { recursive: true });
		for (let i = missingAncestors.length - 1; i >= 0; i -= 1) {
			createdDirs.push(missingAncestors[i]);
		}
	};

	const writeIfMissing = async (filePath: string, content: string): Promise<void> => {
		if (fs.existsSync(filePath)) {
			return;
		}
		await ensureDir(path.dirname(filePath));
		await fs.promises.writeFile(filePath, content, 'utf8');
		createdFiles.push(filePath);
	};

	try {
		await ensureDir(targetDir);
		await writeIfMissing(path.join(targetDir, '.project'), buildMinimalStubDotProject(projectName));
		await writeIfMissing(path.join(targetDir, 'DT-INF', 'PROJECT.PMF'), buildMinimalStubManifest(options.runtimeVersion));
		await writeIfMissing(
			path.join(targetDir, 'src', 'Configuration', 'Configuration.mdo'),
			MINIMAL_STUB_CONFIGURATION_MDO
		);
	} catch {
		// Откатываем частично созданные файлы/каталоги
		for (const f of [...createdFiles].reverse()) {
			await fs.promises.rm(f, { force: true }).catch(() => undefined);
		}
		for (const d of [...createdDirs].reverse()) {
			await fs.promises.rmdir(d).catch(() => undefined);
		}
		return { created: false, cleanup: noopCleanup };
	}

	let cleaned = false;
	const cleanup = async (): Promise<void> => {
		if (cleaned) {
			return;
		}
		cleaned = true;
		if (createdRootDir) {
			await fs.promises
				.rm(targetDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 })
				.catch(() => undefined);
			return;
		}
		for (const f of [...createdFiles].reverse()) {
			await fs.promises.rm(f, { force: true }).catch(() => undefined);
		}
		for (const d of [...createdDirs].reverse()) {
			await fs.promises.rmdir(d).catch(() => undefined);
		}
	};

	return {
		created: createdFiles.length > 0 || createdDirs.length > 0,
		cleanup,
	};
}
