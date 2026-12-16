import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire, Module } from 'node:module';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { resolveSharedStorageRoot, SharedStoragePathOptions } from './sharedStorageCore';

export const BSL_PRO_MODULE_ID = 'bsl-pro';
export const BSL_PRO_RECOMMENDED_VERSION = '0.9.83';
export const BSL_PRO_MANIFEST_FILE = 'pro-manifest.json';

export const BSL_PRO_ENTRY_SEGMENTS: readonly string[] = ['out', 'private', 'bsl', 'index.js'];
export const BSL_PRO_WORKER_SEGMENTS: readonly string[] = [
	'out',
	'private',
	'bsl',
	'bslIndexWorker.js',
];
export const BSL_PRO_PLATFORM_TYPES_SEGMENTS: readonly string[] = [
	'resources',
	'private',
	'bsl',
	'platform-types-8.3.27.json.gz',
];

export const BSL_PRO_REQUIRED_PACK_FILES: readonly (readonly string[])[] = [
	BSL_PRO_ENTRY_SEGMENTS,
	BSL_PRO_WORKER_SEGMENTS,
	BSL_PRO_PLATFORM_TYPES_SEGMENTS,
];

export type BslProModuleSource = 'setting' | 'extension' | 'shared';

export interface BslProModuleLocation {
	source: BslProModuleSource;
	rootDir: string;
	entryPath: string;
}

export interface ProPackManifest {
	schemaVersion: number;
	moduleId: string;
	version: string;
	builtAt?: string;
	files: Record<string, string>;
}

export interface ProPackVerificationResult {
	valid: boolean;
	reason?: string;
	version?: string;
	manifestPresent: boolean;
}

export function resolveSharedProModuleDir(
	options?: SharedStoragePathOptions,
	moduleId: string = BSL_PRO_MODULE_ID
): string {
	return path.join(resolveSharedStorageRoot(options), 'pro-modules', moduleId);
}

export function getBslProEntryPath(rootDir: string): string {
	return path.join(rootDir, ...BSL_PRO_ENTRY_SEGMENTS);
}

interface ParsedSemverTuple {
	readonly major: number;
	readonly minor: number;
	readonly patch: number;
}

function parseSemverTuple(raw: string | undefined): ParsedSemverTuple | undefined {
	if (typeof raw !== 'string') {
		return undefined;
	}
	const trimmed = raw.trim().replace(/^v/i, '');
	const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(trimmed);
	if (!match) {
		return undefined;
	}
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
	};
}

/**
 * Сравнивает две semver-версии (`major.minor.patch`).
 * Возвращает `-1`, `0`, `1` или `undefined`, если одна из строк не является semver.
 */
export function compareSemverVersions(a: string | undefined, b: string | undefined): -1 | 0 | 1 | undefined {
	const pa = parseSemverTuple(a);
	const pb = parseSemverTuple(b);
	if (!pa || !pb) {
		return undefined;
	}
	if (pa.major !== pb.major) {
		return pa.major < pb.major ? -1 : 1;
	}
	if (pa.minor !== pb.minor) {
		return pa.minor < pb.minor ? -1 : 1;
	}
	if (pa.patch !== pb.patch) {
		return pa.patch < pb.patch ? -1 : 1;
	}
	return 0;
}

/**
 * Возвращает `true`, если версия Pro-пакета строго меньше версии расширения.
 */
export function isProPackOutdated(proVersion: string | undefined, extensionVersion: string | undefined): boolean {
	return compareSemverVersions(proVersion, extensionVersion) === -1;
}

export function computeFileSha256(filePath: string): string {
	return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function stripOuterQuotes(raw: string): string {
	const trimmed = raw.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		return trimmed.slice(1, -1).trim();
	}
	return trimmed;
}

export function normalizeBslProRootPath(rawPath: string | undefined): string {
	if (!rawPath) {
		return '';
	}
	const unquoted = stripOuterQuotes(rawPath);
	if (!unquoted) {
		return '';
	}
	const resolved = path.resolve(unquoted);
	const base = path.basename(resolved).toLowerCase();
	if (base === BSL_PRO_MANIFEST_FILE) {
		return path.dirname(resolved);
	}
	if (base === 'index.js') {
		const bslDir = path.dirname(resolved);
		const privDir = path.dirname(bslDir);
		const outDir = path.dirname(privDir);
		if (
			path.basename(bslDir).toLowerCase() === 'bsl' &&
			path.basename(privDir).toLowerCase() === 'private' &&
			path.basename(outDir).toLowerCase() === 'out'
		) {
			return path.dirname(outDir);
		}
	}
	return resolved;
}

export function resolveBslProModuleLocation(options: {
	globalSettingPath?: string;
	extensionPath: string;
	isTestMode: boolean;
	sharedStorageOptions?: SharedStoragePathOptions;
}): BslProModuleLocation | undefined {
	const settingRoot = normalizeBslProRootPath(options.globalSettingPath);
	if (settingRoot) {
		return {
			source: 'setting',
			rootDir: settingRoot,
			entryPath: getBslProEntryPath(settingRoot),
		};
	}

	const extensionRoot = path.resolve(options.extensionPath);
	const extensionEntry = getBslProEntryPath(extensionRoot);
	if (fs.existsSync(extensionEntry)) {
		return {
			source: 'extension',
			rootDir: extensionRoot,
			entryPath: extensionEntry,
		};
	}

	if (!options.isTestMode) {
		const sharedRoot = resolveSharedProModuleDir(options.sharedStorageOptions);
		const sharedEntry = getBslProEntryPath(sharedRoot);
		if (fs.existsSync(sharedEntry)) {
			return {
				source: 'shared',
				rootDir: sharedRoot,
				entryPath: sharedEntry,
			};
		}
	}

	return undefined;
}

function isPathInsideRoot(resolvedRoot: string, targetPath: string): boolean {
	const normalizedRoot = process.platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot;
	const normalizedTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
	const rel = path.relative(normalizedRoot, normalizedTarget);
	return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function verifyProPackDirectory(
	rootDir: string,
	options?: { requireManifest?: boolean; expectedModuleId?: string }
): ProPackVerificationResult {
	const requireManifest = options?.requireManifest ?? true;
	const expectedModuleId = options?.expectedModuleId ?? BSL_PRO_MODULE_ID;

	if (!rootDir || !fs.existsSync(rootDir)) {
		return {
			valid: false,
			manifestPresent: false,
			reason: `Каталог Pro-пакета не найден: ${rootDir || '(пусто)'}`,
		};
	}

	let stat: fs.Stats;
	try {
		stat = fs.statSync(rootDir);
	} catch (err) {
		return {
			valid: false,
			manifestPresent: false,
			reason: `Не удалось прочитать каталог Pro-пакета: ${String(err)}`,
		};
	}
	if (!stat.isDirectory()) {
		return {
			valid: false,
			manifestPresent: false,
			reason: `Указанный путь не является каталогом: ${rootDir}`,
		};
	}

	const resolvedRoot = path.resolve(rootDir);
	for (const segments of BSL_PRO_REQUIRED_PACK_FILES) {
		const abs = path.resolve(resolvedRoot, ...segments);
		if (!isPathInsideRoot(resolvedRoot, abs) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
			return {
				valid: false,
				manifestPresent: false,
				reason: `В Pro-пакете отсутствует обязательный файл: ${segments.join('/')}`,
			};
		}
	}

	const manifestPath = path.join(resolvedRoot, BSL_PRO_MANIFEST_FILE);
	const manifestPresent = fs.existsSync(manifestPath);
	if (!manifestPresent) {
		if (requireManifest) {
			return {
				valid: false,
				manifestPresent: false,
				reason: `Отсутствует манифест целостности ${BSL_PRO_MANIFEST_FILE}.`,
			};
		}
		return { valid: true, manifestPresent: false };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
	} catch (err) {
		return {
			valid: false,
			manifestPresent: true,
			reason: `Повреждён JSON в ${BSL_PRO_MANIFEST_FILE}: ${String(err)}`,
		};
	}

	if (!parsed || typeof parsed !== 'object') {
		return {
			valid: false,
			manifestPresent: true,
			reason: `Некорректная структура ${BSL_PRO_MANIFEST_FILE}.`,
		};
	}

	const manifest = parsed as Partial<ProPackManifest>;
	if (manifest.schemaVersion !== 1) {
		return {
			valid: false,
			manifestPresent: true,
			reason: `Неподдерживаемая версия схемы манифеста: ${String(manifest.schemaVersion)}`,
		};
	}
	if (manifest.moduleId !== expectedModuleId) {
		return {
			valid: false,
			manifestPresent: true,
			reason: `Неверный moduleId в манифесте: ожидался "${expectedModuleId}", получен "${String(manifest.moduleId)}".`,
		};
	}
	if (!manifest.files || typeof manifest.files !== 'object') {
		return {
			valid: false,
			manifestPresent: true,
			reason: `В ${BSL_PRO_MANIFEST_FILE} отсутствует карта контрольных сумм files.`,
		};
	}

	const filesMap = manifest.files as Record<string, unknown>;
	for (const segments of BSL_PRO_REQUIRED_PACK_FILES) {
		const relKey = segments.join('/');
		if (typeof filesMap[relKey] !== 'string' || !filesMap[relKey]) {
			return {
				valid: false,
				manifestPresent: true,
				reason: `В ${BSL_PRO_MANIFEST_FILE} не указан SHA-256 для обязательного файла ${relKey}.`,
			};
		}
	}

	for (const [relKey, expectedHash] of Object.entries(filesMap)) {
		if (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedHash)) {
			return {
				valid: false,
				manifestPresent: true,
				reason: `Некорректный SHA-256 в манифесте для ${relKey}.`,
			};
		}
		if (relKey.includes('\\') || path.isAbsolute(relKey)) {
			return {
				valid: false,
				manifestPresent: true,
				reason: `Недопустимый относительный путь в манифесте: ${relKey}`,
			};
		}
		const targetAbs = path.resolve(resolvedRoot, relKey);
		if (!isPathInsideRoot(resolvedRoot, targetAbs)) {
			return {
				valid: false,
				manifestPresent: true,
				reason: `Обнаружен выход за пределы каталога пакета в манифесте: ${relKey}`,
			};
		}
		if (!fs.existsSync(targetAbs) || !fs.statSync(targetAbs).isFile()) {
			return {
				valid: false,
				manifestPresent: true,
				reason: `Не найден файл из манифеста: ${relKey}`,
			};
		}
		const actualHash = computeFileSha256(targetAbs);
		if (actualHash.toLowerCase() !== expectedHash.toLowerCase()) {
			return {
				valid: false,
				manifestPresent: true,
				reason: `Нарушена контрольная сумма SHA-256 файла ${relKey}.`,
			};
		}
	}

	return {
		valid: true,
		manifestPresent: true,
		version: typeof manifest.version === 'string' ? manifest.version : undefined,
	};
}

export function loadExternalCjsModule<T>(entryPath: string, vscodeModule: unknown): T {
	const resolvedEntry = path.resolve(entryPath);
	const code = fs.readFileSync(resolvedEntry, 'utf8');
	const baseRequire = createRequire(resolvedEntry);
	const customRequire = Object.assign(
		(id: string): unknown => {
			if (id === 'vscode') {
				return vscodeModule;
			}
			return baseRequire(id);
		},
		baseRequire
	);
	const mod = { exports: {} as T };
	const wrapper = vm.runInThisContext(Module.wrap(code), { filename: resolvedEntry }) as (
		exports: T,
		require: NodeRequire,
		module: { exports: T },
		filename: string,
		dirname: string
	) => void;
	wrapper.call(mod.exports, mod.exports, customRequire as NodeRequire, mod, resolvedEntry, path.dirname(resolvedEntry));
	return mod.exports;
}
