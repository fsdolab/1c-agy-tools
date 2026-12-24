/**
 * Резолвер источников сравнения 1C:EDT.
 *
 * Приводит все 5 типов источников (`workspaceProject`, `fileSystem`, `infobase`,
 * `configFile`, `gitRef`) к каноническому каталогу EDT `src/` с автоочисткой
 * временных каталогов и worktree в `dispose()`.
 *
 * Чистый Node-модуль без импорта `vscode`.
 *
 * @module compareSourceResolver
 */

import { exec, spawn, type ChildProcess } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseDotEnv } from '../../shared/runtime/envConfigStore';
import { findEdtInstallations, pickEdtInstallation } from '../../shared/runtime/edtInstallLocator';
import {
	parseServerVersionMismatch,
	platformInstallRoots,
	readCestartDefaultVersion,
	resolveEffectivePlatformVersion,
	resolvePlatformBinaryInRoots,
} from '../../shared/runtime/platformLocator';
import { decodeProcessOutput, ProcessOutputDecoder } from '../../shared/runtime/processExecutor';
import { describeMarker, directoryKey, parseDotProjectXml, parseProjectPmf } from '../../shared/workspace/layoutScanner';
import {
	assertSafeDevIbConnection,
	parseAllowedDbs,
	parseProtectedIbPatterns,
} from '../configuration/incrementalSyncCore';
import { buildDesignerDumpXmlArgs, buildEdtImportArgs, maskSecrets, parseIbConnectionArgs } from '../repoSync/repoSyncCore';
import type { CompareProgressInfo, CompareSourceSpec, ResolvedCompareSource } from './compareTypes';

const DEFAULT_PROCESS_TIMEOUT_MS = 300_000;
const GIT_TIMEOUT_MS = 120_000;

/** Результат выполнения внешней команды при нормализации источника. */
export interface CompareExecResult {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
	readonly timedOut: boolean;
	readonly aborted: boolean;
}

/** Пользовательский исполнитель команд (для тестов и DI без привязки к UI). */
export type CompareCommandExecutor = (
	file: string,
	args: readonly string[],
	options: {
		readonly cwd?: string;
		readonly timeoutMs: number;
		readonly signal?: AbortSignal;
		readonly secrets?: readonly (string | undefined)[];
	}
) => Promise<CompareExecResult>;

/** Опции нормализации источника сравнения. */
export interface ResolveSourceOptions {
	readonly tempBaseDir?: string;
	readonly platformPath?: string;
	readonly requestedPlatformVersion?: string;
	readonly edtPath?: string;
	readonly requestedEdtVersion?: string;
	readonly timeoutMs?: number;
	readonly signal?: AbortSignal;
	readonly forbiddenSyncConnection?: string;
	readonly protectedPatterns?: readonly string[];
	readonly allowedDbs?: readonly string[];
	readonly onProgress?: (info: CompareProgressInfo) => void;
	readonly execCommand?: CompareCommandExecutor;
}

/** Обнаруженная раскладка каталога исходников на диске. */
export type DetectedDirectoryLayout =
	| { readonly kind: 'edt'; readonly projectRoot: string; readonly srcDir: string }
	| { readonly kind: 'designerXml'; readonly projectRoot: string; readonly xmlDir: string }
	| { readonly kind: 'unknown' };

/** Кандидат источника сравнения, обнаруженный внутри проекта или многопроектного контейнера. */
export interface ContainerSourceCandidate {
	readonly format: 'edt' | 'designerXml';
	readonly projectRoot: string;
	readonly sourceDir: string;
	readonly name: string;
	readonly isExtension: boolean;
	readonly baseProject?: string;
	readonly runtimeVersion?: string;
	readonly depth: 0 | 1 | 2 | 3;
}

function killProcessTree(pid: number): void {
	if (process.platform === 'win32') {
		exec(`taskkill /pid ${pid} /t /f`, () => undefined);
		return;
	}
	try {
		process.kill(-pid, 'SIGTERM');
		setTimeout(() => {
			try {
				process.kill(-pid, 'SIGKILL');
			} catch {
				// Группа процессов уже завершилась
			}
		}, 1500).unref();
	} catch {
		// Группа процессов уже завершилась
	}
}

/**
 * Запускает внешний процесс с таймаутом, AbortSignal, декодированием CP866/UTF-8 и маскированием секретов.
 */
export async function runCompareProcess(
	file: string,
	args: readonly string[],
	options: {
		readonly cwd?: string;
		readonly timeoutMs: number;
		readonly signal?: AbortSignal;
		readonly secrets?: readonly (string | undefined)[];
	}
): Promise<CompareExecResult> {
	const secrets = options.secrets ?? [];
	if (options.signal?.aborted) {
		return { exitCode: -1, stdout: '', stderr: 'Операция отменена пользователем.', timedOut: false, aborted: true };
	}

	return new Promise((resolve) => {
		let stdout = '';
		let stderr = '';
		let settled = false;
		let timedOut = false;
		let aborted = false;

		let child: ChildProcess;
		try {
			child = spawn(file, [...args], {
				cwd: options.cwd,
				windowsHide: true,
				detached: process.platform !== 'win32',
				shell: false,
			});
		} catch (err) {
			const msg = maskSecrets(err instanceof Error ? err.message : String(err), secrets);
			resolve({ exitCode: -1, stdout: '', stderr: msg, timedOut: false, aborted: false });
			return;
		}

		const stdoutDecoder = new ProcessOutputDecoder();
		const stderrDecoder = new ProcessOutputDecoder();

		const finish = (exitCode: number): void => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			if (options.signal && onAbort) {
				options.signal.removeEventListener('abort', onAbort);
			}
			resolve({
				exitCode,
				stdout: maskSecrets(stdout, secrets),
				stderr: maskSecrets(stderr, secrets),
				timedOut,
				aborted,
			});
		};

		const onAbort = (): void => {
			aborted = true;
			if (child.pid !== undefined) {
				killProcessTree(child.pid);
			}
		};

		if (options.signal) {
			options.signal.addEventListener('abort', onAbort, { once: true });
		}

		const timer = setTimeout(() => {
			timedOut = true;
			if (child.pid !== undefined) {
				killProcessTree(child.pid);
			}
		}, Math.max(1000, options.timeoutMs));
		timer.unref();

		child.stdout?.on('data', (chunk: Buffer) => {
			const txt = stdoutDecoder.push(chunk);
			if (txt) {
				stdout += txt;
			}
		});

		child.stderr?.on('data', (chunk: Buffer) => {
			const txt = stderrDecoder.push(chunk);
			if (txt) {
				stderr += txt;
			}
		});

		child.on('error', (err) => {
			stderr += err.message;
			finish(-1);
		});

		child.on('close', (code) => {
			stdout += stdoutDecoder.flush();
			stderr += stderrDecoder.flush();
			finish(code ?? -1);
		});
	});
}

const HEAD_READ_BYTES = 16384;
const MAX_CONTAINER_WALK_DEPTH = 3;
const CONTAINER_SKIP_DIRS = new Set([
	'src',
	'node_modules',
	'docs',
	'knowledge_base',
	'reports',
	'backups',
	'articles',
	'out',
	'build',
	'dist',
	'target',
	'coverage',
]);

function fileExistsSync(filePath: string): boolean {
	try {
		return fssync.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function readFileSafeSync(filePath: string): string | undefined {
	try {
		return fssync.readFileSync(filePath, 'utf8');
	} catch {
		return undefined;
	}
}

function readHeadSync(filePath: string, maxBytes = HEAD_READ_BYTES): string | undefined {
	let handle: number | undefined;
	try {
		handle = fssync.openSync(filePath, 'r');
		const buffer = Buffer.alloc(maxBytes);
		const bytesRead = fssync.readSync(handle, buffer, 0, maxBytes, 0);
		return buffer.subarray(0, bytesRead).toString('utf8');
	} catch {
		return undefined;
	} finally {
		if (handle !== undefined) {
			try {
				fssync.closeSync(handle);
			} catch {
				// ignore
			}
		}
	}
}

function clampContainerDepth(containerRoot: string, projectRoot: string): 0 | 1 | 2 | 3 {
	const rel = path.relative(path.resolve(containerRoot), path.resolve(projectRoot));
	if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
		return 0;
	}
	const segments = rel.split(/[\\/]/).filter(Boolean).length;
	if (segments <= 0) {
		return 0;
	}
	if (segments === 1) {
		return 1;
	}
	if (segments === 2) {
		return 2;
	}
	return 3;
}

function buildEdtCandidate(projectRoot: string, srcDir: string, depth: 0 | 1 | 2 | 3): ContainerSourceCandidate {
	const mdoHead = readHeadSync(path.join(srcDir, 'Configuration', 'Configuration.mdo')) ?? '';
	const dotProjectRaw = readFileSafeSync(path.join(projectRoot, '.project'));
	const pmfRaw = readFileSafeSync(path.join(projectRoot, 'DT-INF', 'PROJECT.PMF'));

	const dot = dotProjectRaw !== undefined ? parseDotProjectXml(dotProjectRaw) : { projectName: undefined, natures: [], hasEdtNature: false };
	const pmf = pmfRaw !== undefined ? parseProjectPmf(pmfRaw) : {};
	const markerInfo = mdoHead ? describeMarker(mdoHead, 'edt') : { name: '', version: '', isExtension: false };

	const hasConfigNature = dot.natures.includes('configuration');
	const hasExtNature = dot.natures.includes('extension');
	const hasAdoptedTag = /<objectBelonging>\s*Adopted\s*<\/objectBelonging>/i.test(mdoHead);
	const isExtension = hasConfigNature ? false : Boolean(pmf.baseProject || hasExtNature || hasAdoptedTag);

	const name = markerInfo.name || dot.projectName || path.basename(projectRoot);
	return {
		format: 'edt',
		projectRoot,
		sourceDir: srcDir,
		name,
		isExtension,
		...(pmf.baseProject ? { baseProject: pmf.baseProject } : {}),
		...(pmf.runtimeVersion ? { runtimeVersion: pmf.runtimeVersion } : {}),
		depth,
	};
}

function buildDesignerCandidate(projectRoot: string, xmlDir: string, depth: 0 | 1 | 2 | 3): ContainerSourceCandidate {
	const xmlHead = readHeadSync(path.join(xmlDir, 'Configuration.xml')) ?? '';
	const markerInfo = xmlHead ? describeMarker(xmlHead, 'designer') : { name: '', version: '', isExtension: false };
	const isExtension = /<ObjectBelonging>\s*Adopted\s*<\/ObjectBelonging>/i.test(xmlHead);
	const name = markerInfo.name || path.basename(projectRoot);
	return {
		format: 'designerXml',
		projectRoot,
		sourceDir: xmlDir,
		name,
		isExtension,
		depth,
	};
}

function inspectDirectCandidate(
	targetDir: string,
	depth: 0 | 1 | 2 | 3,
	allowDirectSrcDir: boolean
): ContainerSourceCandidate | undefined {
	if (allowDirectSrcDir && fileExistsSync(path.join(targetDir, 'Configuration', 'Configuration.mdo'))) {
		const projectRoot = path.basename(targetDir).toLowerCase() === 'src' ? path.dirname(targetDir) : targetDir;
		return buildEdtCandidate(projectRoot, targetDir, depth);
	}

	const underSrc = path.join(targetDir, 'src');
	if (fileExistsSync(path.join(underSrc, 'Configuration', 'Configuration.mdo'))) {
		return buildEdtCandidate(targetDir, underSrc, depth);
	}

	if (fileExistsSync(path.join(targetDir, 'Configuration.xml'))) {
		return buildDesignerCandidate(targetDir, targetDir, depth);
	}

	const srcCf = path.join(targetDir, 'src', 'cf');
	if (fileExistsSync(path.join(srcCf, 'Configuration.xml'))) {
		return buildDesignerCandidate(targetDir, srcCf, depth);
	}

	return undefined;
}

function resolveDotEnvCandidate(containerRoot: string): ContainerSourceCandidate | undefined {
	const envRaw = readFileSafeSync(path.join(containerRoot, '.env'));
	if (envRaw === undefined) {
		return undefined;
	}
	const envMap = parseDotEnv(envRaw);
	const candidates = [envMap.get('EDT_PROJECT_SRC')?.trim(), envMap.get('SYNC_CFG_EDT_DIR')?.trim()].filter(
		(v): v is string => Boolean(v)
	);
	for (const relOrAbs of candidates) {
		const resolvedTarget = path.resolve(containerRoot, relOrAbs);
		const candidate = inspectDirectCandidate(resolvedTarget, 0, true);
		if (candidate) {
			return {
				...candidate,
				depth: clampContainerDepth(containerRoot, candidate.projectRoot),
			};
		}
	}
	return undefined;
}

function isSkippedContainerDir(name: string): boolean {
	if (name.startsWith('.')) {
		return true;
	}
	return CONTAINER_SKIP_DIRS.has(name.toLowerCase());
}

function walkContainerDepthCandidates(containerRoot: string): ContainerSourceCandidate[] {
	const collected: ContainerSourceCandidate[] = [];

	const walkDir = (dir: string, depth: 1 | 2 | 3): void => {
		let entries: fssync.Dirent[];
		try {
			entries = fssync.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

		for (const entry of entries) {
			if (!entry.isDirectory() || isSkippedContainerDir(entry.name)) {
				continue;
			}
			const subDir = path.join(dir, entry.name);
			const matched = inspectDirectCandidate(subDir, depth, false);
			if (matched) {
				collected.push(matched);
				continue;
			}
			if (depth < MAX_CONTAINER_WALK_DEPTH) {
				walkDir(subDir, (depth + 1) as 2 | 3);
			}
		}
	};

	walkDir(containerRoot, 1);
	return collected;
}

function compareContainerCandidates(
	containerRoot: string,
	a: ContainerSourceCandidate,
	b: ContainerSourceCandidate,
	envProjectKey?: string
): number {
	const extDiff = (a.isExtension ? 1 : 0) - (b.isExtension ? 1 : 0);
	if (extDiff !== 0) {
		return extDiff;
	}
	if (envProjectKey) {
		const aEnv = directoryKey(a.projectRoot) === envProjectKey ? 0 : 1;
		const bEnv = directoryKey(b.projectRoot) === envProjectKey ? 0 : 1;
		if (aEnv !== bEnv) {
			return aEnv - bEnv;
		}
	}
	if (a.depth !== b.depth) {
		return a.depth - b.depth;
	}
	const rootBase = path.basename(containerRoot).toLowerCase();
	const aBaseMatch = path.basename(a.projectRoot).toLowerCase() === rootBase ? 0 : 1;
	const bBaseMatch = path.basename(b.projectRoot).toLowerCase() === rootBase ? 0 : 1;
	if (aBaseMatch !== bBaseMatch) {
		return aBaseMatch - bBaseMatch;
	}
	const isInCfgGroup = (candidate: ContainerSourceCandidate): number => {
		const rel = path.relative(containerRoot, candidate.projectRoot);
		const segments = rel.split(/[\\/]/).map((s) => s.toLowerCase());
		return segments.includes('cfg') ? 0 : 1;
	};
	const cfgDiff = isInCfgGroup(a) - isInCfgGroup(b);
	if (cfgDiff !== 0) {
		return cfgDiff;
	}
	const nameCmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
	if (nameCmp !== 0) {
		return nameCmp;
	}
	return a.projectRoot.localeCompare(b.projectRoot, undefined, { sensitivity: 'base' });
}

function candidateToDetectedLayout(candidate: ContainerSourceCandidate): DetectedDirectoryLayout {
	if (candidate.format === 'edt') {
		return {
			kind: 'edt',
			projectRoot: candidate.projectRoot,
			srcDir: candidate.sourceDir,
		};
	}
	return {
		kind: 'designerXml',
		projectRoot: candidate.projectRoot,
		xmlDir: candidate.sourceDir,
	};
}

/**
 * Возвращает список всех проектов 1С (основных конфигураций и расширений CFE),
 * обнаруженных в каталоге или многопроектном контейнере (глубина 0..3, с учётом `.env`).
 */
export function listContainerSources(targetPath: string): ContainerSourceCandidate[] {
	const resolved = path.resolve(targetPath);
	const direct = inspectDirectCandidate(resolved, 0, true);
	if (direct) {
		return [direct];
	}

	const byKey = new Map<string, ContainerSourceCandidate>();
	const envCandidate = resolveDotEnvCandidate(resolved);
	let envKey: string | undefined;
	if (envCandidate) {
		envKey = directoryKey(envCandidate.projectRoot);
		byKey.set(envKey, envCandidate);
	}

	for (const candidate of walkContainerDepthCandidates(resolved)) {
		const key = directoryKey(candidate.projectRoot);
		if (!byKey.has(key)) {
			byKey.set(key, candidate);
		}
	}

	const list = [...byKey.values()];
	list.sort((a, b) => compareContainerCandidates(resolved, a, b, envKey));
	return list;
}

/**
 * Определяет формат проекта 1С в указанном каталоге (EDT `src/` или XML Конфигуратора),
 * включая разрешение `.env` (`EDT_PROJECT_SRC`) и многопроектных контейнеров глубины 1..3.
 */
export function detectSourceDirectoryLayout(targetPath: string): DetectedDirectoryLayout {
	const resolved = path.resolve(targetPath);

	// 1. Уровень 0: прямое попадание (EDT src/, корень EDT, XML Конфигуратора)
	const direct = inspectDirectCandidate(resolved, 0, true);
	if (direct) {
		return candidateToDetectedLayout(direct);
	}

	// 2. Явный путь в .env (EDT_PROJECT_SRC / SYNC_CFG_EDT_DIR)
	const envCandidate = resolveDotEnvCandidate(resolved);
	if (envCandidate) {
		return candidateToDetectedLayout(envCandidate);
	}

	// 3–4. Многопроектные контейнеры и EDT Workspace (глубина 1..3):
	// основная конфигурация приоритетнее расширений CFE
	const candidates = walkContainerDepthCandidates(resolved);
	if (candidates.length === 0) {
		return { kind: 'unknown' };
	}
	candidates.sort((a, b) => compareContainerCandidates(resolved, a, b));
	return candidateToDetectedLayout(candidates[0]);
}

/**
 * Находит бинарь `1cv8` платформы 1С.
 */
export function resolve1cv8Binary(options: ResolveSourceOptions = {}): string {
	const roots = platformInstallRoots({ configured: options.platformPath ?? process.env.ONEC_PLATFORM_PATH });
	const requestedVersion = resolveEffectivePlatformVersion({
		settingVersion: options.requestedPlatformVersion,
		cestartDefaultVersion: readCestartDefaultVersion(),
	});
	const bin = resolvePlatformBinaryInRoots(roots, '1cv8', {
		requestedVersion,
	});
	if (!bin) {
		throw new Error('Не найден исполняемый файл 1cv8. Укажите путь к платформе 1С в настройках.');
	}
	return bin;
}

/**
 * Находит бинарь `1cedtcli` для импорта XML в формат EDT.
 */
export function resolveEdtCliBinary(options: ResolveSourceOptions = {}): string {
	const lookup = findEdtInstallations(options.edtPath ?? process.env.EDT_PATH ?? '');
	const picked = pickEdtInstallation(lookup.installations, options.requestedEdtVersion);
	if (!picked) {
		throw new Error('Не найден исполняемый файл 1cedtcli. Установите 1C:EDT или укажите путь к ней в настройках.');
	}
	return picked.cli;
}

/** Формирует аргументы `1cv8 CREATEINFOBASE` для временной файловой ИБ. */
export function buildCreateTempIbArgs(ibDir: string, outLogPath?: string): string[] {
	const args = [
		'CREATEINFOBASE',
		`File="${ibDir}"`,
		'/DisableStartupDialogs',
		'/DisableStartupMessages',
		'/DisableSplash',
	];
	if (outLogPath) {
		args.push('/Out', outLogPath);
	}
	return args;
}

/** Формирует аргументы `1cv8 DESIGNER /LoadCfg` для временной файловой ИБ (`.cf` или `.cfe`). */
export function buildLoadConfigFileArgs(opts: {
	readonly ibDir: string;
	readonly configFilePath: string;
	readonly extensionName?: string;
	readonly outLogPath?: string;
}): string[] {
	const args = [
		'DESIGNER',
		'/DisableStartupDialogs',
		'/DisableStartupMessages',
		'/DisableSplash',
		'/F',
		opts.ibDir,
		'/LoadCfg',
		opts.configFilePath,
	];
	if (opts.extensionName?.trim()) {
		args.push('-Extension', opts.extensionName.trim());
	}
	if (opts.outLogPath) {
		args.push('/Out', opts.outLogPath);
	}
	return args;
}

/** Формирует аргументы `git worktree add --detach` для безопасного извлечения ref во временный каталог. */
export function buildGitWorktreeAddArgs(worktreeDir: string, gitRef: string): string[] {
	return ['worktree', 'add', '--detach', worktreeDir, gitRef];
}

/** Формирует аргументы `git archive` для экспорта подкаталога или ref в поток tar. */
export function buildGitArchiveArgs(gitRef: string, subPath?: string): string[] {
	const args = ['archive', '--format=tar', gitRef];
	if (subPath?.trim()) {
		args.push('--', subPath.trim());
	}
	return args;
}

async function readLogSafe(logPath: string): Promise<string> {
	try {
		const buf = await fs.readFile(logPath);
		return decodeProcessOutput(buf);
	} catch {
		return '';
	}
}

function makeTempCompareDir(baseDir?: string, suffix = 'src'): string {
	const root = baseDir ?? path.join(os.tmpdir(), '1c-agy-tools-compare');
	fssync.mkdirSync(root, { recursive: true });
	const rand = crypto.randomBytes(6).toString('hex');
	const dir = path.join(root, `${suffix}-${Date.now()}-${rand}`);
	fssync.mkdirSync(dir, { recursive: true });
	return dir;
}

async function runEdtImportToTemp(params: {
	readonly xmlDir: string;
	readonly edtWorkspaceDir: string;
	readonly edtProjectDir: string;
	readonly options: ResolveSourceOptions;
	readonly spec: CompareSourceSpec;
	readonly execCommand: CompareCommandExecutor;
}): Promise<string> {
	const cli = resolveEdtCliBinary({
		...params.options,
		edtPath: params.spec.edtPath ?? params.options.edtPath,
	});
	await fs.mkdir(params.edtWorkspaceDir, { recursive: true });
	await fs.mkdir(path.dirname(params.edtProjectDir), { recursive: true });

	const args = buildEdtImportArgs({
		edtWorkspaceDir: params.edtWorkspaceDir,
		xmlDir: params.xmlDir,
		edtProjectDir: params.edtProjectDir,
	});

	const timeoutMs = params.spec.timeoutMs ?? params.options.timeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS;
	const res = await params.execCommand(cli, args, {
		timeoutMs,
		signal: params.options.signal,
		secrets: [params.spec.ibPassword],
	});

	if (res.aborted) {
		throw new Error('Импорт конфигурации в 1C:EDT отменён.');
	}
	if (res.timedOut) {
		throw new Error(`Таймаут импорта конфигурации в 1C:EDT (${timeoutMs} мс).`);
	}
	if (res.exitCode !== 0) {
		const details = maskSecrets((res.stderr || res.stdout).trim(), [params.spec.ibPassword]);
		throw new Error(`Ошибка 1cedtcli import (код ${res.exitCode}): ${details || 'без деталей'}`);
	}

	const srcDir = path.join(params.edtProjectDir, 'src');
	if (!fileExistsSync(path.join(srcDir, 'Configuration', 'Configuration.mdo'))) {
		throw new Error(`После 1cedtcli import не найден файл ${path.join(srcDir, 'Configuration', 'Configuration.mdo')}.`);
	}
	return srcDir;
}

function deriveExtensionNameFromCfe(filePath: string, explicit?: string): string {
	if (explicit?.trim()) {
		return explicit.trim();
	}
	const base = path.basename(filePath, path.extname(filePath)).trim();
	return base || 'Extension1';
}

function assertEnvSafeInfobase(connectionString: string, options: ResolveSourceOptions): void {
	const forbiddenSync = options.forbiddenSyncConnection ?? process.env.SYNC_IB_CONNECTION;
	const protectedPatterns = options.protectedPatterns ?? parseProtectedIbPatterns(process.env.PROTECTED_IB_PATTERNS);
	const allowedDbs = options.allowedDbs ?? parseAllowedDbs(process.env.RUNTIME_1C_ALLOWED_DBS);
	assertSafeDevIbConnection(connectionString, forbiddenSync, protectedPatterns, allowedDbs);
}

/**
 * Нормализует один источник сравнения к каноническому каталогу EDT `src/`.
 */
export async function resolveCompareSource(
	spec: CompareSourceSpec,
	options: ResolveSourceOptions = {}
): Promise<ResolvedCompareSource> {
	if (options.signal?.aborted) {
		throw new Error('Подготовка источника сравнения отменена.');
	}
	const execCommand = options.execCommand ?? runCompareProcess;
	const timeoutMs = spec.timeoutMs ?? options.timeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS;
	const secrets = [spec.ibPassword];

	options.onProgress?.({
		phase: 'resolving',
		message: `Подготовка источника «${spec.label ?? spec.target}» (${spec.kind})…`,
	});

	if (spec.kind === 'workspaceProject' || spec.kind === 'fileSystem') {
		const target = path.resolve(spec.target);
		const layout = detectSourceDirectoryLayout(target);
		if (layout.kind === 'edt') {
			return {
				kind: spec.kind,
				originalTarget: spec.target,
				label: spec.label ?? path.basename(layout.projectRoot),
				projectRoot: layout.projectRoot,
				srcDir: layout.srcDir,
				isTemp: false,
				formatDetected: 'edt',
				dispose: async () => undefined,
			};
		}
		if (layout.kind === 'designerXml') {
			const tempDir = makeTempCompareDir(options.tempBaseDir, 'xml2edt');
			try {
				const edtWorkspaceDir = path.join(tempDir, 'ws');
				const edtProjectDir = path.join(tempDir, 'edt');
				const srcDir = await runEdtImportToTemp({
					xmlDir: layout.xmlDir,
					edtWorkspaceDir,
					edtProjectDir,
					options,
					spec,
					execCommand,
				});
				return {
					kind: spec.kind,
					originalTarget: spec.target,
					label: spec.label ?? path.basename(layout.projectRoot),
					projectRoot: edtProjectDir,
					srcDir,
					isTemp: true,
					tempDir,
					formatDetected: 'designerXml',
					dispose: async () => {
						await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
					},
				};
			} catch (err) {
				await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
				throw err;
			}
		}
		throw new Error(
			`Каталог «${spec.target}» не содержит проект 1C:EDT (Configuration/Configuration.mdo) или XML Конфигуратора (Configuration.xml).`
		);
	}

	if (spec.kind === 'infobase') {
		assertEnvSafeInfobase(spec.target, options);
		const connArgs = parseIbConnectionArgs(spec.target);
		if (connArgs.length < 2) {
			throw new Error('Некорректная строка подключения к ИБ для сравнения.');
		}

		const tempDir = makeTempCompareDir(options.tempBaseDir, 'ib2edt');
		try {
			const bin1c = resolve1cv8Binary({
				...options,
				platformPath: spec.platformPath ?? options.platformPath,
			});
			const xmlDir = path.join(tempDir, 'xml');
			const logPath = path.join(tempDir, 'dump-xml.log');
			await fs.mkdir(xmlDir, { recursive: true });

			const dumpArgs = buildDesignerDumpXmlArgs({
				connectionString: spec.target,
				ibUser: spec.ibUser,
				ibPassword: spec.ibPassword,
				xmlDir,
				extensionName: spec.extensionName,
				incremental: false,
				outLogPath: logPath,
			});

			let dumpRes = await execCommand(bin1c, dumpArgs, {
				timeoutMs,
				signal: options.signal,
				secrets,
			});
			if (!dumpRes.aborted && !dumpRes.timedOut && dumpRes.exitCode !== 0) {
				const logTextFirst = maskSecrets(await readLogSafe(logPath), secrets);
				const mismatch = parseServerVersionMismatch(
					[logTextFirst, dumpRes.stderr, dumpRes.stdout].filter(Boolean).join('\n')
				);
				if (mismatch) {
					const roots = platformInstallRoots({ configured: spec.platformPath ?? options.platformPath ?? process.env.ONEC_PLATFORM_PATH });
					const retryBin = resolvePlatformBinaryInRoots(roots, '1cv8', {
						requestedVersion: mismatch.serverVersion,
					});
					if (retryBin && path.resolve(retryBin).toLowerCase() !== path.resolve(bin1c).toLowerCase()) {
						dumpRes = await execCommand(retryBin, dumpArgs, {
							timeoutMs,
							signal: options.signal,
							secrets,
						});
					}
				}
			}
			if (dumpRes.aborted) {
				throw new Error('Выгрузка конфигурации из ИБ отменена.');
			}
			if (dumpRes.timedOut) {
				throw new Error(`Таймаут выгрузки конфигурации из ИБ (${timeoutMs} мс).`);
			}
			if (dumpRes.exitCode !== 0) {
				const logText = maskSecrets(await readLogSafe(logPath), secrets);
				const details = logText.trim() || maskSecrets((dumpRes.stderr || dumpRes.stdout).trim(), secrets);
				throw new Error(`Ошибка выгрузки ИБ в XML (код ${dumpRes.exitCode}): ${details || 'без деталей'}`);
			}

			const edtWorkspaceDir = path.join(tempDir, 'ws');
			const edtProjectDir = path.join(tempDir, 'edt');
			const srcDir = await runEdtImportToTemp({
				xmlDir,
				edtWorkspaceDir,
				edtProjectDir,
				options,
				spec,
				execCommand,
			});

			return {
				kind: spec.kind,
				originalTarget: spec.target,
				label: spec.label ?? (spec.extensionName ? `ИБ (${spec.extensionName})` : 'Информационная база'),
				projectRoot: edtProjectDir,
				srcDir,
				isTemp: true,
				tempDir,
				formatDetected: 'infobase',
				dispose: async () => {
					await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
				},
			};
		} catch (err) {
			await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
			throw err;
		}
	}

	if (spec.kind === 'configFile') {
		const cfPath = path.resolve(spec.target);
		const ext = path.extname(cfPath).toLowerCase();
		if (ext !== '.cf' && ext !== '.cfe') {
			throw new Error(`Неподдерживаемое расширение файла конфигурации «${spec.target}» (ожидается .cf или .cfe).`);
		}
		if (!fileExistsSync(cfPath)) {
			throw new Error(`Файл конфигурации не найден: ${cfPath}`);
		}

		const tempDir = makeTempCompareDir(options.tempBaseDir, 'cf2edt');
		try {
			const bin1c = resolve1cv8Binary({
				...options,
				platformPath: spec.platformPath ?? options.platformPath,
			});
			const ibDir = path.join(tempDir, 'temp-ib');
			const xmlDir = path.join(tempDir, 'xml');
			await fs.mkdir(ibDir, { recursive: true });
			await fs.mkdir(xmlDir, { recursive: true });

			const createLog = path.join(tempDir, 'create-ib.log');
			const createRes = await execCommand(bin1c, buildCreateTempIbArgs(ibDir, createLog), {
				timeoutMs,
				signal: options.signal,
				secrets,
			});
			if (createRes.aborted) {
				throw new Error('Создание временной ИБ для файла конфигурации отменено.');
			}
			if (createRes.timedOut || createRes.exitCode !== 0) {
				const logText = maskSecrets(await readLogSafe(createLog), secrets);
				throw new Error(
					`Не удалось создать временную ИБ для разбора ${path.basename(cfPath)} (код ${createRes.exitCode}): ${
						logText.trim() || createRes.stderr || createRes.stdout
					}`
				);
			}

			const extensionName = ext === '.cfe' ? deriveExtensionNameFromCfe(cfPath, spec.extensionName) : undefined;
			const loadLog = path.join(tempDir, 'load-cfg.log');
			const loadRes = await execCommand(
				bin1c,
				buildLoadConfigFileArgs({
					ibDir,
					configFilePath: cfPath,
					extensionName,
					outLogPath: loadLog,
				}),
				{
					timeoutMs,
					signal: options.signal,
					secrets,
				}
			);
			if (loadRes.aborted) {
				throw new Error('Загрузка файла конфигурации во временную ИБ отменена.');
			}
			if (loadRes.timedOut || loadRes.exitCode !== 0) {
				const logText = maskSecrets(await readLogSafe(loadLog), secrets);
				throw new Error(
					`Ошибка загрузки ${path.basename(cfPath)} (код ${loadRes.exitCode}): ${
						logText.trim() || loadRes.stderr || loadRes.stdout
					}`
				);
			}

			const dumpLog = path.join(tempDir, 'dump-xml.log');
			const dumpArgs = buildDesignerDumpXmlArgs({
				connectionString: `/F "${ibDir}"`,
				xmlDir,
				extensionName,
				incremental: false,
				outLogPath: dumpLog,
			});
			const dumpRes = await execCommand(bin1c, dumpArgs, {
				timeoutMs,
				signal: options.signal,
				secrets,
			});
			if (dumpRes.aborted) {
				throw new Error('Выгрузка XML из временной ИБ отменена.');
			}
			if (dumpRes.timedOut || dumpRes.exitCode !== 0) {
				const logText = maskSecrets(await readLogSafe(dumpLog), secrets);
				throw new Error(
					`Ошибка выгрузки XML из ${path.basename(cfPath)} (код ${dumpRes.exitCode}): ${
						logText.trim() || dumpRes.stderr || dumpRes.stdout
					}`
				);
			}

			const edtWorkspaceDir = path.join(tempDir, 'ws');
			const edtProjectDir = path.join(tempDir, 'edt');
			const srcDir = await runEdtImportToTemp({
				xmlDir,
				edtWorkspaceDir,
				edtProjectDir,
				options,
				spec,
				execCommand,
			});

			return {
				kind: spec.kind,
				originalTarget: spec.target,
				label: spec.label ?? path.basename(cfPath),
				projectRoot: edtProjectDir,
				srcDir,
				isTemp: true,
				tempDir,
				formatDetected: 'configFile',
				dispose: async () => {
					await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
				},
			};
		} catch (err) {
			await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
			throw err;
		}
	}

	if (spec.kind === 'gitRef') {
		const repoTarget = path.resolve(spec.target);
		const gitRef = spec.gitRef?.trim() || 'HEAD';
		const revParseRes = await execCommand('git', ['-C', repoTarget, 'rev-parse', '--show-toplevel'], {
			timeoutMs: Math.min(timeoutMs, GIT_TIMEOUT_MS),
			signal: options.signal,
		});
		if (revParseRes.exitCode !== 0) {
			throw new Error(`Каталог «${spec.target}» не является Git-репозиторием: ${revParseRes.stderr || revParseRes.stdout}`);
		}
		const repoRoot = revParseRes.stdout.trim() || repoTarget;
		const relSubPath = spec.subPath?.trim()
			|| (path.resolve(repoRoot).toLowerCase() !== repoTarget.toLowerCase()
				? path.relative(repoRoot, repoTarget).replace(/\\/g, '/')
				: '');

		const tempDir = makeTempCompareDir(options.tempBaseDir, 'gitwt');
		const worktreeDir = path.join(tempDir, 'wt');
		let worktreeCreated = false;

		const cleanupGit = async (): Promise<void> => {
			if (worktreeCreated) {
				await execCommand('git', ['-C', repoRoot, 'worktree', 'remove', '--force', worktreeDir], {
					timeoutMs: 30_000,
				}).catch(() => undefined);
			}
			await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
		};

		try {
			const wtRes = await execCommand('git', ['-C', repoRoot, ...buildGitWorktreeAddArgs(worktreeDir, gitRef)], {
				timeoutMs: Math.min(timeoutMs, GIT_TIMEOUT_MS),
				signal: options.signal,
			});
			if (wtRes.aborted) {
				throw new Error('Извлечение ветки/коммита Git отменено.');
			}
			if (wtRes.exitCode !== 0) {
				throw new Error(`Не удалось создать git worktree для «${gitRef}»: ${wtRes.stderr || wtRes.stdout}`);
			}
			worktreeCreated = true;

			const inspectedDir = relSubPath ? path.join(worktreeDir, relSubPath) : worktreeDir;
			let layout = detectSourceDirectoryLayout(inspectedDir);
			if (layout.kind === 'unknown' && relSubPath) {
				layout = detectSourceDirectoryLayout(worktreeDir);
			}

			if (layout.kind === 'edt') {
				return {
					kind: spec.kind,
					originalTarget: spec.target,
					label: spec.label ?? `${path.basename(repoRoot)}@${gitRef}`,
					projectRoot: layout.projectRoot,
					srcDir: layout.srcDir,
					isTemp: true,
					tempDir,
					worktreeRepoDir: repoRoot,
					formatDetected: 'gitRef',
					dispose: cleanupGit,
				};
			}

			if (layout.kind === 'designerXml') {
				const edtWorkspaceDir = path.join(tempDir, 'ws');
				const edtProjectDir = path.join(tempDir, 'edt');
				const srcDir = await runEdtImportToTemp({
					xmlDir: layout.xmlDir,
					edtWorkspaceDir,
					edtProjectDir,
					options,
					spec,
					execCommand,
				});
				return {
					kind: spec.kind,
					originalTarget: spec.target,
					label: spec.label ?? `${path.basename(repoRoot)}@${gitRef}`,
					projectRoot: edtProjectDir,
					srcDir,
					isTemp: true,
					tempDir,
					worktreeRepoDir: repoRoot,
					formatDetected: 'gitRef',
					dispose: cleanupGit,
				};
			}

			throw new Error(`В Git-ссылке «${gitRef}» не обнаружен проект 1C:EDT или XML Конфигуратора.`);
		} catch (err) {
			await cleanupGit();
			throw err;
		}
	}

	const neverKind: never = spec.kind;
	throw new Error(`Неизвестный тип источника сравнения: ${String(neverKind)}`);
}

/**
 * Параллельно нормализует все указанные источники (main, other, опционально ancestor)
 * с откатом и очисткой уже созданных временных ресурсов при ошибке.
 */
export async function resolveAllCompareSources(
	specs: {
		readonly main: CompareSourceSpec;
		readonly other: CompareSourceSpec;
		readonly ancestor?: CompareSourceSpec;
	},
	options: ResolveSourceOptions = {}
): Promise<{
	readonly main: ResolvedCompareSource;
	readonly other: ResolvedCompareSource;
	readonly ancestor?: ResolvedCompareSource;
	disposeAll(): Promise<void>;
}> {
	const created: ResolvedCompareSource[] = [];
	try {
		const mainPromise = resolveCompareSource(specs.main, options).then((r) => {
			created.push(r);
			return r;
		});
		const otherPromise = resolveCompareSource(specs.other, options).then((r) => {
			created.push(r);
			return r;
		});
		const ancestorPromise = specs.ancestor
			? resolveCompareSource(specs.ancestor, options).then((r) => {
					created.push(r);
					return r;
				})
			: Promise.resolve(undefined);

		const [main, other, ancestor] = await Promise.all([mainPromise, otherPromise, ancestorPromise]);
		return {
			main,
			other,
			...(ancestor ? { ancestor } : {}),
			disposeAll: async () => {
				await Promise.all([
					main.dispose(),
					other.dispose(),
					ancestor ? ancestor.dispose() : Promise.resolve(),
				]);
			},
		};
	} catch (err) {
		await Promise.all(created.map((r) => r.dispose().catch(() => undefined)));
		throw err;
	}
}
