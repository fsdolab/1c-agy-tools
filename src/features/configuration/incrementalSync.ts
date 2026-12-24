/**
 * Инкрементальная загрузка/обновление конфигурации и расширений 1С
 * по изменённым файлам (Git diff / `.agt/changed-files.txt`) нативно через `1cv8 DESIGNER`.
 *
 * @module incrementalSync
 */

import { exec, spawn } from 'node:child_process';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { parseDotEnv } from '../../shared/runtime/envConfigStore';
import { resolveGitDirectory } from '../../shared/runtime/envConfigStore';
import { logger } from '../../shared/runtime/structuredLogger';
import { notifyQuiet } from '../../shared/runtime/structuredLogger';
import { platformBinaryFileName, resolvePlatformBinaryInRoots } from '../../shared/runtime/platformLocator';
import { projectPlatformRoots } from '../../shared/runtime/platformConfig';
import { decodeProcessOutput } from '../../shared/runtime/processExecutor';
import { resolveProjectLayout, type SourceRoot } from '../../shared/workspace/layoutScanner';
import {
	AGT_CHANGED_FILES_REL_PATH,
	AGT_INCREMENTAL_XML_REL_DIR,
	PROJECT_STATE_DIR,
} from '../../shared/projectStateDir';
import { runnerPath } from '../../shared/workspace/layoutScanner';
import { currentRoot, projectOf } from '../../shared/workspace/activeProjectState';
import { ensureWorkspaceTrusted, isWorkspaceTrusted } from '../../shared/workspace/projectContextAdapter';
import {
	edtBaseProjectOfAsync,
	edtProjectName,
	readEdtSettings,
	resolveEdt,
	runEdtExports,
} from '../edt/edtCliEngine';
import { findEdtInstallations, pickEdtInstallation, type EdtInstallation } from '../../shared/runtime/edtInstallLocator';
import { analyzeExclusiveLockFailure, maskSecrets, parseIbConnectionArgs } from '../repoSync/repoSyncCore';
import { TaskOutputChain } from '../tasks/platformTask';
import {
	acquireExclusiveLock,
	buildGetGenerationIdDesignerArgs,
	canonicalIbLockKey,
	generationTargetKey,
	parseConfigGenerationId,
	readIbGenerationState,
	resolveIbLockPath,
	writeIbGenerationState,
} from './ibExecutionGuard';
import type { CommandExecutionOptions } from '../../shared/runtime/executionContracts';
import {
	assertSafeDevIbConnection,
	buildIncrementalLoadDesignerArgs,
	buildUpdateDbCfgDesignerArgs,
	encodeListFileUtf8Bom,
	formatLoadConfigFilesList,
	formatRelativePathFor1cv8,
	groupChangedFilesBy1CSource,
	is1CMetadataSourceFile,
	maskDesignerArgsForLog,
	parseAllowedDbs,
	parseChangedFilesListText,
	parseGitDiffNameStatus,
	parseGitPorcelainStatus,
	parseProtectedIbPatterns,
	planXmlPartialLoad,
	resolveUpdateDb,
	UPDATE_DB_AFTER_LOAD_SETTING_KEY,
	type GitChangedFileEntry,
	type IncrementalFileGroup,
	type IncrementalSourceRoot,
	type IncrementalTargetKind,
	type PartialLoadInputEntry,
	type UpdateDbAfterLoad,
} from './incrementalSyncCore';

export const CHANGED_FILES_REL_PATH = AGT_CHANGED_FILES_REL_PATH;

const log = logger.scope('incrementalSync');

const GIT_TIMEOUT_MS = 15_000;
const DESIGNER_TIMEOUT_MS = 300_000;

type ChangeSourceKind = 'git-status' | 'git-head1' | 'list';

interface CollectedChangedFile {
	absolutePath: string;
	relativeToProject: string;
	deleted: boolean;
	sources: Set<'Git' | 'Список'>;
	status?: string;
}

interface ExecOutputResult {
	exitCode: number;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	cancelled: boolean;
}

/** Последовательная очередь записи в `.agt/changed-files.txt` для защиты от гонок при сохранении. */
let saveQueue: Promise<void> = Promise.resolve();

function killSpawnTree(pid: number | undefined): void {
	if (pid === undefined || pid <= 0) {
		return;
	}
	if (process.platform === 'win32') {
		exec(`taskkill /pid ${pid} /t /f`, () => undefined);
	} else {
		try {
			process.kill(-pid, 'SIGTERM');
			setTimeout(() => {
				try {
					process.kill(-pid, 'SIGKILL');
				} catch {
					// Процесс уже завершён
				}
			}, 2000).unref();
		} catch {
			// Процесс уже завершён
		}
	}
}

function runSpawnWithTimeout(
	command: string,
	args: readonly string[],
	cwd: string,
	timeoutMs: number,
	token?: vscode.CancellationToken
): Promise<ExecOutputResult> {
	return new Promise((resolve) => {
		let settled = false;
		let timedOut = false;
		let cancelled = false;
		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];

		const child = spawn(command, args, {
			cwd,
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
			detached: process.platform !== 'win32',
		});

		const timer = setTimeout(() => {
			timedOut = true;
			killSpawnTree(child.pid);
		}, timeoutMs);

		const cancelDisposable = token?.onCancellationRequested(() => {
			cancelled = true;
			killSpawnTree(child.pid);
		});

		const finish = (exitCode: number): void => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			cancelDisposable?.dispose();
			resolve({
				exitCode,
				stdout: decodeProcessOutput(Buffer.concat(stdoutChunks)),
				stderr: decodeProcessOutput(Buffer.concat(stderrChunks)),
				timedOut,
				cancelled,
			});
		};

		child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
		child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
		child.on('error', (err) => {
			stderrChunks.push(Buffer.from(err.message, 'utf8'));
			finish(1);
		});
		child.on('close', (code) => {
			finish(code ?? 1);
		});
	});
}

function normalizePosixRel(fromDir: string, targetPath: string): string {
	return path.relative(fromDir, targetPath).replace(/\\/g, '/');
}

function isSameOrInside(rootDir: string, filePath: string): boolean {
	const rel = path.relative(path.resolve(rootDir), path.resolve(filePath));
	return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Читает переменные `.env` из корня проекта.
 */
async function readProjectDotEnv(projectRoot: string): Promise<Map<string, string>> {
	const envPath = path.join(projectRoot, '.env');
	if (!fssync.existsSync(envPath)) {
		return new Map();
	}
	try {
		const content = await fs.readFile(envPath, 'utf8');
		return parseDotEnv(content);
	} catch (error) {
		log.warn(`Не удалось прочитать ${envPath}: ${(error as Error).message}`);
		return new Map();
	}
}

/**
 * Собирает все корни конфигураций и расширений проекта (включая подпроекты).
 */
async function collectProjectSourceRoots(projectRoot: string): Promise<IncrementalSourceRoot[]> {
	const visitedProjects = new Set<string>();
	const collectedRoots: IncrementalSourceRoot[] = [];
	const seenRootKeys = new Set<string>();

	const addSourceRoot = (sr: SourceRoot): void => {
		const resolved = path.resolve(sr.dir);
		const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
		if (seenRootKeys.has(key)) {
			return;
		}
		seenRootKeys.add(key);

		const kind: IncrementalTargetKind =
			sr.format === 'designer'
				? sr.isExtension
					? 'xml-cfe'
					: 'xml-cfg'
				: sr.isExtension
					? 'edt-cfe'
					: 'edt-cfg';

		collectedRoots.push({
			kind,
			rootPath: resolved,
			...(sr.isExtension && sr.name ? { extensionName: sr.name } : {}),
		});
	};

	const visitProject = async (dir: string): Promise<void> => {
		const resolved = path.resolve(dir);
		const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
		if (visitedProjects.has(key)) {
			return;
		}
		visitedProjects.add(key);

		try {
			const layout = await resolveProjectLayout(resolved);
			if (layout.configuration) {
				addSourceRoot(layout.configuration);
			}
			for (const other of layout.others) {
				addSourceRoot(other);
			}
			for (const ext of layout.extensions) {
				addSourceRoot(ext);
			}
			for (const testExt of layout.testExtensions) {
				addSourceRoot(testExt);
			}
			for (const sub of layout.subProjects) {
				await visitProject(sub);
			}
		} catch (error) {
			log.warn(`Ошибка чтения раскладки проекта ${resolved}: ${(error as Error).message}`);
		}
	};

	await visitProject(projectRoot);
	return collectedRoots;
}

/**
 * Находит уникальные Git-репозитории (top-level каталоги) в проекте и его корнях исходников.
 */
async function discoverGitTopLevels(
	projectRoot: string,
	sourceRoots: readonly IncrementalSourceRoot[]
): Promise<string[]> {
	const candidates = new Set<string>([path.resolve(projectRoot)]);
	for (const sr of sourceRoots) {
		candidates.add(path.resolve(sr.rootPath));
	}

	// Проверяем типичные подпапки многорепозиторной структуры (cfg, cfe/*)
	for (const sub of ['cfg', 'cfe']) {
		const subDir = path.join(projectRoot, sub);
		if (fssync.existsSync(subDir)) {
			candidates.add(subDir);
			if (sub === 'cfe') {
				try {
					const entries = await fs.readdir(subDir, { withFileTypes: true });
					for (const entry of entries) {
						if (entry.isDirectory() && !entry.name.startsWith('.')) {
							candidates.add(path.join(subDir, entry.name));
						}
					}
				} catch {
					// Игнорируем недоступные подкаталоги
				}
			}
		}
	}

	const topLevels: string[] = [];
	const seenTopLevels = new Set<string>();

	for (const candidate of candidates) {
		if (!resolveGitDirectory(candidate)) {
			continue;
		}
		const res = await runSpawnWithTimeout('git', ['rev-parse', '--show-toplevel'], candidate, GIT_TIMEOUT_MS);
		if (res.exitCode !== 0) {
			continue;
		}
		const topLevel = res.stdout.trim();
		if (!topLevel) {
			continue;
		}
		const resolvedTop = path.resolve(topLevel);
		const key = process.platform === 'win32' ? resolvedTop.toLowerCase() : resolvedTop;
		if (!seenTopLevels.has(key)) {
			seenTopLevels.add(key);
			topLevels.push(resolvedTop);
		}
	}

	return topLevels;
}

/**
 * Собирает изменённые файлы из Git-репозиториев проекта.
 */
async function collectFromGit(
	projectRoot: string,
	sourceRoots: readonly IncrementalSourceRoot[],
	mode: 'status' | 'head1'
): Promise<{ entries: Array<{ absolutePath: string; entry: GitChangedFileEntry }>; errors: string[] }> {
	const topLevels = await discoverGitTopLevels(projectRoot, sourceRoots);
	const entries: Array<{ absolutePath: string; entry: GitChangedFileEntry }> = [];
	const errors: string[] = [];

	for (const repoDir of topLevels) {
		const gitArgs = mode === 'status' ? ['status', '--porcelain=v1', '-uall'] : ['diff', '--name-status', 'HEAD~1'];
		const res = await runSpawnWithTimeout('git', gitArgs, repoDir, GIT_TIMEOUT_MS);
		if (res.exitCode !== 0) {
			const errMsg = res.stderr.trim() || `git завершился с кодом ${res.exitCode}`;
			errors.push(`${repoDir}: ${errMsg}`);
			continue;
		}
		const parsed = mode === 'status' ? parseGitPorcelainStatus(res.stdout) : parseGitDiffNameStatus(res.stdout);
		for (const item of parsed) {
			const absolutePath = path.resolve(repoDir, item.relativePath);
			entries.push({ absolutePath, entry: item });
		}
	}

	return { entries, errors };
}

/**
 * Читает список путей из `<root>/.agt/changed-files.txt`.
 */
async function readChangedFilesList(projectRoot: string): Promise<string[]> {
	const listPath = path.join(projectRoot, CHANGED_FILES_REL_PATH);
	if (!fssync.existsSync(listPath)) {
		return [];
	}
	try {
		const text = await fs.readFile(listPath, 'utf8');
		return parseChangedFilesListText(text);
	} catch (error) {
		log.warn(`Не удалось прочитать ${listPath}: ${(error as Error).message}`);
		return [];
	}
}

/**
 * Записывает относительный путь сохранённого файла в `<root>/.agt/changed-files.txt` (без дубликатов).
 */
async function appendSavedFileToList(projectRoot: string, filePath: string): Promise<void> {
	const listPath = path.join(projectRoot, CHANGED_FILES_REL_PATH);
	const relativePath = normalizePosixRel(projectRoot, filePath);
	if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
		return;
	}

	await fs.mkdir(path.dirname(listPath), { recursive: true });
	const existingText = fssync.existsSync(listPath) ? await fs.readFile(listPath, 'utf8') : '';
	const existingItems = parseChangedFilesListText(existingText);
	const key = process.platform === 'win32' ? relativePath.toLowerCase() : relativePath;
	const alreadyPresent = existingItems.some(
		(item) => (process.platform === 'win32' ? item.toLowerCase() : item) === key
	);
	if (alreadyPresent) {
		return;
	}

	const nextItems = [...existingItems, relativePath];
	await fs.writeFile(listPath, `${nextItems.join('\n')}\n`, 'utf8');
}

/**
 * Разрешает путь к исполняемому файлу `1cv8` (из `.env` `ONEC_BIN_PATH` или через настройки/платформу).
 */
function resolve1cv8Executable(projectRoot: string, onecBinEnv?: string): string | undefined {
	const trimmed = onecBinEnv?.trim();
	if (trimmed) {
		const binName = platformBinaryFileName('1cv8', process.platform);
		if (trimmed.toLowerCase().endsWith(binName.toLowerCase()) && fssync.existsSync(trimmed)) {
			return trimmed;
		}
		const insideDir = path.join(trimmed, binName);
		if (fssync.existsSync(insideDir)) {
			return insideDir;
		}
		const insideBin = path.join(trimmed, 'bin', binName);
		if (fssync.existsSync(insideBin)) {
			return insideBin;
		}
		if (fssync.existsSync(trimmed)) {
			return trimmed;
		}
	}

	return resolvePlatformBinaryInRoots(projectPlatformRoots(projectRoot), '1cv8');
}

/**
 * Извлекает читаемые имена объектов метаданных из относительных путей EDT (`src/<Kind>/<Name>/...`).
 */
function summarizeEdtObjects(files: readonly { relativeToSourceRoot: string }[]): string[] {
	const objects = new Set<string>();
	for (const file of files) {
		const parts = file.relativeToSourceRoot.replace(/\\/g, '/').split('/').filter(Boolean);
		if (parts[0] === 'src' && parts.length >= 3) {
			objects.add(`${parts[1]}/${parts[2]}`);
		} else if (parts.length >= 2) {
			objects.add(`${parts[0]}/${parts[1]}`);
		} else if (parts[0]) {
			objects.add(parts[0]);
		}
	}
	return [...objects];
}

/**
 * Сопоставляет изменённые файлы EDT-группы с существующими XML-файлами в каталоге XML-выгрузки.
 */
function mapEdtFilesToExistingXmlFiles(
	edtFiles: readonly { relativeToSourceRoot: string; absolutePath?: string }[],
	xmlDir: string,
	statusByAbsPath?: ReadonlyMap<string, string | undefined>
): PartialLoadInputEntry[] {
	const matched: PartialLoadInputEntry[] = [];
	const seen = new Set<string>();

	const addIfExists = (relPath: string, status?: string): void => {
		const fullPath = path.join(xmlDir, relPath);
		if (!fssync.existsSync(fullPath)) {
			return;
		}
		const normalized = relPath.replace(/\\/g, '/');
		const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
		if (!seen.has(key)) {
			seen.add(key);
			matched.push(status ? { relativePath: normalized, status } : { relativePath: normalized });
		}
	};

	for (const file of edtFiles) {
		const norm = file.relativeToSourceRoot.replace(/\\/g, '/');
		if (!norm.startsWith('src/')) {
			continue;
		}
		const absKey = file.absolutePath
			? (process.platform === 'win32' ? file.absolutePath.toLowerCase() : file.absolutePath)
			: undefined;
		const status = absKey ? statusByAbsPath?.get(absKey) : undefined;
		const withoutSrc = norm.slice('src/'.length);
		const parts = withoutSrc.split('/').filter(Boolean);
		if (parts.length < 2) {
			continue;
		}
		const metaKind = parts[0];
		const objectName = parts[1];
		const last = parts[parts.length - 1];
		const lastLower = last.toLowerCase();

		if (metaKind === 'Configuration') {
			if (objectName === 'Configuration.mdo') {
				addIfExists('Configuration.xml', status);
			} else if (lastLower.endsWith('.bsl')) {
				addIfExists(`Ext/${last}`, status);
			}
			continue;
		}

		// Описание объекта в XML-выгрузке конфигуратора: <MetaKind>/<ObjectName>.xml
		addIfExists(`${metaKind}/${objectName}.xml`, status);

		if (metaKind === 'CommonForms') {
			addIfExists(`CommonForms/${objectName}/Ext/Form.xml`, status);
			if (lastLower.endsWith('.bsl')) {
				addIfExists(`CommonForms/${objectName}/Ext/Form/Module.bsl`, status);
			}
			continue;
		}

		if (metaKind === 'Roles' && (lastLower === 'rights.rights' || objectName.toLowerCase().endsWith('rights'))) {
			addIfExists(`Roles/${objectName}/Ext/Rights.xml`, status);
			continue;
		}

		// Модули и формы: в EDT лежат в src/<Kind>/<Obj>/<Module>.bsl или Forms/<Form>/...
		if (lastLower.endsWith('.bsl')) {
			const bslBase = path.posix.basename(last, '.bsl');
			if (parts[2] === 'Forms' && parts.length >= 4) {
				addIfExists(`${metaKind}/${objectName}/Forms/${parts[3]}.xml`, status);
				addIfExists(`${metaKind}/${objectName}/Forms/${parts[3]}/Ext/Form.xml`, status);
				addIfExists(`${metaKind}/${objectName}/Forms/${parts[3]}/Ext/Form/Module.bsl`, status);
			} else if (parts[2] === 'Commands' && parts.length >= 4) {
				addIfExists(`${metaKind}/${objectName}/Commands/${parts[3]}/Ext/CommandModule.bsl`, status);
			} else {
				addIfExists(`${metaKind}/${objectName}/Ext/${bslBase}.bsl`, status);
			}
		} else if (parts[2] === 'Forms' && parts.length >= 4) {
			addIfExists(`${metaKind}/${objectName}/Forms/${parts[3]}.xml`, status);
			addIfExists(`${metaKind}/${objectName}/Forms/${parts[3]}/Ext/Form.xml`, status);
		} else if (parts[2] === 'Templates' && parts.length >= 4) {
			addIfExists(`${metaKind}/${objectName}/Templates/${parts[3]}.xml`, status);
			for (const ext of ['xml', 'bin', 'txt', 'html', 'mxl']) {
				addIfExists(`${metaKind}/${objectName}/Templates/${parts[3]}/Ext/Template.${ext}`, status);
			}
		} else if (lastLower === 'predefined.xml' || lastLower.endsWith('.mdo')) {
			addIfExists(`${metaKind}/${objectName}/Ext/Predefined.xml`, status);
		}
	}

	return matched;
}

async function readOutLogSafely(outLogPath: string, ibPassword?: string): Promise<string> {
	if (!fssync.existsSync(outLogPath)) {
		return '';
	}
	try {
		const rawBytes = await fs.readFile(outLogPath);
		return maskSecrets(decodeProcessOutput(rawBytes), [ibPassword]).trim();
	} catch (err) {
		log.warn(`Не удалось прочитать лог конфигуратора ${outLogPath}: ${(err as Error).message}`);
		return '';
	}
}

async function runDesignerStep(options: {
	stepTitle: string;
	onecBin: string;
	args: readonly string[];
	cwd: string;
	outLogPath: string;
	ibPassword?: string;
	token?: vscode.CancellationToken;
}): Promise<{ ok: boolean; logText: string; errorMessage?: string }> {
	const maskedCmd = maskDesignerArgsForLog(options.args, [options.ibPassword])
		.map((part) => (/\s/.test(part) ? `"${part}"` : part))
		.join(' ');
	log.info(`${options.stepTitle}: "${options.onecBin}" ${maskedCmd}`);

	const result = await runSpawnWithTimeout(
		options.onecBin,
		options.args,
		options.cwd,
		DESIGNER_TIMEOUT_MS,
		options.token
	);

	const logText = await readOutLogSafely(options.outLogPath, options.ibPassword);
	if (logText) {
		log.info(`Вывод конфигуратора (/Out):\n${logText}`);
	}
	if (result.stdout.trim()) {
		log.info(`stdout:\n${maskSecrets(result.stdout.trim(), [options.ibPassword])}`);
	}
	if (result.stderr.trim()) {
		log.warn(`stderr:\n${maskSecrets(result.stderr.trim(), [options.ibPassword])}`);
	}

	if (result.cancelled) {
		return { ok: false, logText, errorMessage: 'Операция отменена пользователем.' };
	}
	if (result.timedOut) {
		return { ok: false, logText, errorMessage: 'Превышен таймаут выполнения 1cv8 DESIGNER.' };
	}
	if (result.exitCode !== 0) {
		const tail = logText ? `: ${logText.split(/\r?\n/).slice(-3).join(' | ')}` : '';
		return { ok: false, logText, errorMessage: `1cv8 DESIGNER завершился с кодом ${result.exitCode}${tail}` };
	}

	return { ok: true, logText };
}

async function queryConfigGenerationId(options: {
	onecBin: string;
	projectRoot: string;
	connectionString: string;
	ibUser?: string;
	ibPassword?: string;
	extensionName?: string;
	token?: vscode.CancellationToken;
}): Promise<string | undefined> {
	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-genid-'));
	const outLogPath = path.join(tmpDir, 'genid.log');
	try {
		const args = buildGetGenerationIdDesignerArgs({
			connectionString: options.connectionString,
			ibUser: options.ibUser,
			ibPassword: options.ibPassword,
			extensionName: options.extensionName,
			outLogPath,
		});
		const step = await runDesignerStep({
			stepTitle: 'Чтение GetConfigGenerationID',
			onecBin: options.onecBin,
			args,
			cwd: options.projectRoot,
			outLogPath,
			ibPassword: options.ibPassword,
			token: options.token,
		});
		if (!step.ok) {
			return undefined;
		}
		return parseConfigGenerationId(step.logText);
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

function resolveEdtInstallationForProject(
	projectRoot: string,
	envMap: ReadonlyMap<string, string>
): EdtInstallation | undefined {
	const settings = readEdtSettings(projectRoot);
	const bySettings = resolveEdt(settings);
	if (bySettings) {
		return bySettings;
	}
	const envEdtCli = envMap.get('EDT_CLI_PATH')?.trim();
	if (!envEdtCli) {
		return undefined;
	}
	const resolvedEnv = path.isAbsolute(envEdtCli) ? envEdtCli : path.resolve(projectRoot, envEdtCli);
	const candidateDir =
		fssync.existsSync(resolvedEnv) && fssync.statSync(resolvedEnv).isFile()
			? path.dirname(resolvedEnv)
			: resolvedEnv;
	const { installations } = findEdtInstallations(candidateDir);
	return pickEdtInstallation(installations, settings.version);
}

/**
 * Автоматически экспортирует EDT-проект во временный staging-каталог `.agt/incremental-xml/`.
 */
async function autoExportEdtGroupToStaging(
	group: IncrementalFileGroup,
	projectRoot: string,
	envMap: ReadonlyMap<string, string>
): Promise<string | undefined> {
	const installation = resolveEdtInstallationForProject(projectRoot, envMap);
	if (!installation) {
		return undefined;
	}
	const layout = await resolveProjectLayout(projectRoot);
	const configurations = [...(layout.configuration ? [layout.configuration] : []), ...layout.others]
		.filter((sr) => sr.format === 'edt')
		.map((sr) => sr.dir);
	const baseProjectDirAbs =
		group.targetKind === 'edt-cfe'
			? await edtBaseProjectOfAsync(group.sourceRoot, {
					configurations,
					projectName: edtProjectName,
					active: layout.configuration?.format === 'edt' ? layout.configuration.dir : undefined,
				})
			: undefined;

	const safeTargetName = group.extensionName
		? `ext-${group.extensionName.replace(/[^A-Za-zА-Яа-яЁё0-9._-]/g, '_')}`
		: 'cfg';
	const relTarget = path.posix.join(PROJECT_STATE_DIR, 'incremental-xml', safeTargetName);
	const absTarget = path.resolve(projectRoot, relTarget);
	const projectRel = runnerPath(projectRoot, group.sourceRoot);
	const baseRel = baseProjectDirAbs ? runnerPath(projectRoot, baseProjectDirAbs) : undefined;

	log.info(`Автоматический экспорт EDT -> XML в ${absTarget}...`);
	const res = await runEdtExports(
		[
			{
				projectDir: projectRel,
				target: relTarget,
				...(baseRel ? { baseProjectDir: baseRel } : {}),
			},
		],
		{
			workspaceRoot: projectRoot,
			buildDir: AGT_INCREMENTAL_XML_REL_DIR,
			output: new TaskOutputChain(true),
			installation,
		}
	);
	if (res.exitCode !== 0) {
		log.warn(`Автоэкспорт EDT завершился с кодом ${res.exitCode}: ${res.error ?? 'неизвестная ошибка'}`);
		return undefined;
	}
	return fssync.existsSync(path.join(absTarget, 'Configuration.xml')) ? absTarget : undefined;
}

/**
 * Выполняет частичную загрузку одной XML-группы через `1cv8 DESIGNER /LoadConfigFromFiles -partial -listFile`
 * и при необходимости отдельным процессом запускает `/UpdateDBCfg -Dynamic-`.
 */
async function executeXmlGroupLoad(options: {
	onecBin: string;
	projectRoot: string;
	xmlDir: string;
	loadEntries: readonly PartialLoadInputEntry[];
	extensionName?: string;
	connectionString: string;
	ibUser?: string;
	ibPassword?: string;
	updateDbCfg: boolean;
	updateConfigDumpInfo: boolean;
	checkGenerationId: boolean;
	token?: vscode.CancellationToken;
}): Promise<{ ok: boolean; message: string }> {
	const plan = planXmlPartialLoad(options.loadEntries, options.xmlDir);
	if (plan.loadFiles.length === 0) {
		return { ok: true, message: 'Нет файлов для частичной загрузки.' };
	}

	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-inc-'));
	const filesListPath = path.join(tmpDir, 'files.txt');
	const loadLogPath = path.join(tmpDir, 'designer-load.log');
	const updateLogPath = path.join(tmpDir, 'designer-updatedb.log');

	try {
		const formattedFiles = plan.loadFiles.map((rel) => formatRelativePathFor1cv8(rel, process.platform));
		const filesContent = formatLoadConfigFilesList(formattedFiles, {
			pathSeparator: process.platform === 'win32' ? '\\' : '/',
		});
		await fs.writeFile(filesListPath, encodeListFileUtf8Bom(filesContent));

		if (plan.addedDescriptors.length > 0) {
			log.info(`Автоматически добавлены XML-дескрипторы (${plan.addedDescriptors.length}): ${plan.addedDescriptors.join(', ')}`);
		}
		log.info(`Список -listFile (${formattedFiles.length} шт.):\n${filesContent}`);

		const loadArgs = buildIncrementalLoadDesignerArgs({
			connectionString: options.connectionString,
			ibUser: options.ibUser,
			ibPassword: options.ibPassword,
			xmlDir: options.xmlDir,
			filesListPath,
			extensionName: options.extensionName,
			updateConfigDumpInfo: options.updateConfigDumpInfo,
			outLogPath: loadLogPath,
		});

		const loadRes = await runDesignerStep({
			stepTitle: 'Шаг 1/2: Частичная загрузка XML (-partial -listFile)',
			onecBin: options.onecBin,
			args: loadArgs,
			cwd: options.projectRoot,
			outLogPath: loadLogPath,
			ibPassword: options.ibPassword,
			token: options.token,
		});
		if (!loadRes.ok) {
			return { ok: false, message: loadRes.errorMessage ?? 'Ошибка загрузки XML.' };
		}

		if (options.updateDbCfg) {
			const connFlag = parseIbConnectionArgs(options.connectionString)[0];
			const updateArgs = buildUpdateDbCfgDesignerArgs({
				connectionString: options.connectionString,
				ibUser: options.ibUser,
				ibPassword: options.ibPassword,
				extensionName: options.extensionName,
				allowDynamic: false,
				serverSide: !options.extensionName && connFlag === '/S',
				outLogPath: updateLogPath,
			});
			let updateRes = await runDesignerStep({
				stepTitle: 'Шаг 2/2: Обновление конфигурации БД (/UpdateDBCfg -Dynamic-)',
				onecBin: options.onecBin,
				args: updateArgs,
				cwd: options.projectRoot,
				outLogPath: updateLogPath,
				ibPassword: options.ibPassword,
				token: options.token,
			});
			if (!updateRes.ok) {
				const lockInfo = analyzeExclusiveLockFailure(updateRes.logText || updateRes.errorMessage || '');
				let shouldForceRetry = false;
				if (lockInfo.isExclusiveLock) {
					if (lockInfo.onlyBackgroundJobs) {
						log.warn(
							`обнаружены блокирующие фоновые задания (${lockInfo.blockingApps.length}) — повторяем /UpdateDBCfg с -SessionTerminate force`
						);
						shouldForceRetry = true;
					} else {
						const uniqueApps = [...new Set(lockInfo.blockingApps)];
						const appsHint = uniqueApps.length > 0 ? ` (${uniqueApps.join(', ')})` : '';
						const choice = await vscode.window.showWarningMessage(
							`Информационная база заблокирована активными сеансами${appsHint}. Завершить их и повторить /UpdateDBCfg?`,
							{ modal: true },
							'Завершить сеансы и обновить БД',
							'Отмена'
						);
						shouldForceRetry = choice === 'Завершить сеансы и обновить БД';
					}
				}
				if (shouldForceRetry) {
					const retryArgs = buildUpdateDbCfgDesignerArgs({
						connectionString: options.connectionString,
						ibUser: options.ibUser,
						ibPassword: options.ibPassword,
						extensionName: options.extensionName,
						allowDynamic: false,
						serverSide: !options.extensionName && connFlag === '/S',
						sessionTerminate: 'force',
						outLogPath: updateLogPath,
					});
					updateRes = await runDesignerStep({
						stepTitle: 'Шаг 2/2 (повтор): Обновление конфигурации БД (/UpdateDBCfg -Dynamic- -SessionTerminate force)',
						onecBin: options.onecBin,
						args: retryArgs,
						cwd: options.projectRoot,
						outLogPath: updateLogPath,
						ibPassword: options.ibPassword,
						token: options.token,
					});
				}
			}
			if (!updateRes.ok) {
				return {
					ok: false,
					message: `Файлы загружены, но /UpdateDBCfg не завершился: ${updateRes.errorMessage ?? 'ошибка'}`,
				};
			}
		}

		if (options.checkGenerationId) {
			const newGenId = await queryConfigGenerationId({
				onecBin: options.onecBin,
				projectRoot: options.projectRoot,
				connectionString: options.connectionString,
				ibUser: options.ibUser,
				ibPassword: options.ibPassword,
				extensionName: options.extensionName,
				token: options.token,
			});
			if (newGenId) {
				const ibKey = canonicalIbLockKey(options.connectionString);
				const targetKey = generationTargetKey(options.extensionName);
				await writeIbGenerationState(options.projectRoot, ibKey, targetKey, {
					generationId: newGenId,
					updatedAt: new Date().toISOString(),
					source: 'ide',
					filesCount: formattedFiles.length,
				});
			}
		}

		return {
			ok: true,
			message: `Загружено файлов: ${formattedFiles.length}${options.extensionName ? ` (расширение ${options.extensionName})` : ''}.`,
		};
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * Команда: показать изменённые файлы 1С (Git + `.agt/changed-files.txt`).
 */
async function showChangedFilesCommand(): Promise<void> {
	const root = currentRoot();
	if (!root) {
		void vscode.window.showInformationMessage('Откройте проект 1С в рабочей области.');
		return;
	}

	const sourceRoots = await collectProjectSourceRoots(root);
	const merged = new Map<string, CollectedChangedFile>();

	const addEntry = (
		absolutePath: string,
		source: 'Git' | 'Список',
		deleted: boolean,
		status?: string
	): void => {
		if (!is1CMetadataSourceFile(absolutePath)) {
			return;
		}
		const resolved = path.resolve(absolutePath);
		const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
		const existing = merged.get(key);
		if (existing) {
			existing.sources.add(source);
			existing.deleted = existing.deleted && deleted;
			if (status && !existing.status) {
				existing.status = status;
			}
			return;
		}
		merged.set(key, {
			absolutePath: resolved,
			relativeToProject: normalizePosixRel(root, resolved),
			deleted,
			sources: new Set([source]),
			status,
		});
	};

	const gitResult = await collectFromGit(root, sourceRoots, 'status');
	for (const item of gitResult.entries) {
		addEntry(item.absolutePath, 'Git', item.entry.deleted, item.entry.status);
	}

	const listItems = await readChangedFilesList(root);
	for (const rel of listItems) {
		const abs = path.resolve(root, rel);
		addEntry(abs, 'Список', !fssync.existsSync(abs));
	}

	if (merged.size === 0) {
		void vscode.window.showInformationMessage('Изменённых файлов исходников 1С не найдено.');
		return;
	}

	interface ChangedFileQuickPickItem extends vscode.QuickPickItem {
		file: CollectedChangedFile;
	}

	const items: ChangedFileQuickPickItem[] = [...merged.values()]
		.sort((a, b) => a.relativeToProject.localeCompare(b.relativeToProject))
		.map((file) => {
			const badges = [...file.sources].join(', ');
			const statusSuffix = file.deleted ? ' · Удалён' : file.status ? ` · ${file.status}` : '';
			return {
				label: `$(file-code) ${path.basename(file.relativeToProject)}`,
				description: `[${badges}${statusSuffix}]`,
				detail: file.relativeToProject,
				file,
			};
		});

	const picked = await vscode.window.showQuickPick(items, {
		title: 'Изменённые файлы 1С',
		placeHolder: 'Выберите файл для открытия в редакторе',
		matchOnDescription: true,
		matchOnDetail: true,
	});
	if (!picked) {
		return;
	}

	if (picked.file.deleted || !fssync.existsSync(picked.file.absolutePath)) {
		void vscode.window.showWarningMessage(`Файл отсутствует на диске: ${picked.file.relativeToProject}`);
		return;
	}

	const doc = await vscode.window.showTextDocument(vscode.Uri.file(picked.file.absolutePath));
	void doc;
}

/**
 * Команда: очистить список `.agt/changed-files.txt`.
 */
async function clearChangedFilesListCommand(): Promise<void> {
	const root = currentRoot();
	if (!root) {
		void vscode.window.showInformationMessage('Откройте проект 1С в рабочей области.');
		return;
	}

	const listPath = path.join(root, CHANGED_FILES_REL_PATH);
	if (!fssync.existsSync(listPath)) {
		notifyQuiet('Список .agt/changed-files.txt уже пуст');
		return;
	}

	await fs.writeFile(listPath, '', 'utf8');
	notifyQuiet('Список изменённых файлов .agt/changed-files.txt очищен');
}

/**
 * Определяет каталог XML-выгрузки для EDT-группы из `.env` или настроек расширения.
 */
function findConfiguredXmlDirForEdtGroup(
	group: IncrementalFileGroup,
	envMap: ReadonlyMap<string, string>,
	projectRoot: string
): string | undefined {
	const envCandidate =
		group.targetKind === 'edt-cfe'
			? envMap.get('DEV_XML_EXT_DIR') || envMap.get('XML_DIR')
			: envMap.get('DEV_XML_CFG_DIR') || envMap.get('XML_DIR');

	const settingDir = vscode.workspace
		.getConfiguration('1c-agy-tools', vscode.Uri.file(projectRoot))
		.get<string>('incrementalSync.xmlExportDir', '')
		.trim();

	const rawDir = envCandidate?.trim() || settingDir;
	if (!rawDir) {
		return undefined;
	}
	const resolved = path.isAbsolute(rawDir) ? rawDir : path.resolve(projectRoot, rawDir);
	return fssync.existsSync(path.join(resolved, 'Configuration.xml')) ? resolved : undefined;
}

/**
 * Команда: инкрементальная загрузка изменённых файлов в ИБ разработки.
 */
async function loadChangedFilesCommand(): Promise<void> {
	if (!ensureWorkspaceTrusted('инкрементальная загрузка изменённых файлов')) {
		return;
	}

	const root = currentRoot();
	if (!root) {
		void vscode.window.showWarningMessage('Откройте проект 1С в рабочей области.');
		return;
	}

	interface SourceQuickPickItem extends vscode.QuickPickItem {
		sourceKind: ChangeSourceKind;
	}

	const sourceItems: SourceQuickPickItem[] = [
		{
			sourceKind: 'git-status',
			label: 'Git: незафиксированные изменения',
			description: 'git status --porcelain',
		},
		{
			sourceKind: 'git-head1',
			label: 'Git: изменения от HEAD~1',
			description: 'git diff --name-status HEAD~1',
		},
		{
			sourceKind: 'list',
			label: 'Список .agt/changed-files.txt',
			description: 'Файлы из .agt/changed-files.txt',
		},
	];

	const sourceChoice = await vscode.window.showQuickPick(sourceItems, {
		title: 'Инкрементальная загрузка изменённых файлов',
		placeHolder: 'Выберите источник списка изменённых файлов',
	});
	if (!sourceChoice) {
		return;
	}

	const sourceRoots = await collectProjectSourceRoots(root);
	const existingFiles = new Map<string, { absolutePath: string; relativeToProject: string; status?: string }>();
	const deletedFiles: string[] = [];

	if (sourceChoice.sourceKind === 'list') {
		const relPaths = await readChangedFilesList(root);
		for (const rel of relPaths) {
			const abs = path.resolve(root, rel);
			if (!is1CMetadataSourceFile(abs)) {
				continue;
			}
			if (!fssync.existsSync(abs)) {
				deletedFiles.push(normalizePosixRel(root, abs));
				continue;
			}
			const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
			existingFiles.set(key, {
				absolutePath: abs,
				relativeToProject: normalizePosixRel(root, abs),
			});
		}
	} else {
		const gitRes = await collectFromGit(root, sourceRoots, sourceChoice.sourceKind === 'git-status' ? 'status' : 'head1');
		if (gitRes.entries.length === 0 && gitRes.errors.length > 0) {
			void vscode.window.showErrorMessage(`Не удалось получить список изменений из Git: ${gitRes.errors[0]}`);
			return;
		}
		for (const item of gitRes.entries) {
			if (!is1CMetadataSourceFile(item.absolutePath)) {
				continue;
			}
			const abs = path.resolve(item.absolutePath);
			if (item.entry.deleted || !fssync.existsSync(abs)) {
				deletedFiles.push(normalizePosixRel(root, abs));
				continue;
			}
			const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
			existingFiles.set(key, {
				absolutePath: abs,
				relativeToProject: normalizePosixRel(root, abs),
				status: item.entry.status,
			});
		}
	}

	if (deletedFiles.length > 0) {
		log.warn(`Пропущены удалённые файлы (${deletedFiles.length}):\n${deletedFiles.join('\n')}`);
	}

	if (existingFiles.size === 0) {
		const suffix = deletedFiles.length > 0 ? ` (обнаружены только удалённые файлы: ${deletedFiles.length})` : '';
		void vscode.window.showInformationMessage(`Нет существующих изменённых файлов 1С для загрузки${suffix}.`);
		return;
	}

	const multiItems = [...existingFiles.values()]
		.sort((a, b) => a.relativeToProject.localeCompare(b.relativeToProject))
		.map((entry) => ({
			label: path.basename(entry.relativeToProject),
			description: entry.status ?? '',
			detail: entry.relativeToProject,
			picked: true,
			absolutePath: entry.absolutePath,
		}));

	const selectedItems = await vscode.window.showQuickPick(multiItems, {
		title: 'Подтверждение файлов для инкрементальной загрузки',
		placeHolder: 'Отметьте файлы для загрузки (по умолчанию выбраны все)',
		canPickMany: true,
		matchOnDetail: true,
	});
	if (!selectedItems || selectedItems.length === 0) {
		return;
	}

	if (sourceRoots.length === 0) {
		void vscode.window.showWarningMessage(
			'В проекте не найдены корни конфигураций или расширений 1С (Configuration.xml / src/Configuration/Configuration.mdo).'
		);
		return;
	}

	const selectedAbsPaths = selectedItems.map((item) => item.absolutePath);
	const groups = groupChangedFilesBy1CSource(selectedAbsPaths, sourceRoots, { pathSeparator: '/' });
	if (groups.length === 0) {
		void vscode.window.showWarningMessage(
			'Выбранные файлы не принадлежат ни одному корню конфигурации или расширения 1С.'
		);
		return;
	}

	const groupedSet = new Set(
		groups.flatMap((g) => g.files.map((f) => (process.platform === 'win32' ? f.absolutePath.toLowerCase() : f.absolutePath)))
	);
	const ungrouped = selectedAbsPaths.filter(
		(p) => !groupedSet.has(process.platform === 'win32' ? p.toLowerCase() : p)
	);
	if (ungrouped.length > 0) {
		log.warn(`Не отнесены ни к одному корню 1С (${ungrouped.length}):\n${ungrouped.join('\n')}`);
	}

	const envMap = await readProjectDotEnv(root);
	const devConnection = envMap.get('DEV_IB_CONNECTION') ?? '';
	const syncConnection = envMap.get('SYNC_IB_CONNECTION');
	const protectedPatterns = parseProtectedIbPatterns(envMap.get('PROTECTED_IB_PATTERNS'));
	const allowedDbs = parseAllowedDbs(envMap.get('RUNTIME_1C_ALLOWED_DBS'));
	const ibUser = envMap.get('DEV_IB_USER');
	const ibPassword = envMap.get('DEV_IB_PASSWORD');

	// Жёсткая защита до любых операций экспорта и подключения
	try {
		assertSafeDevIbConnection(devConnection, syncConnection, protectedPatterns, allowedDbs);
	} catch (error) {
		const message = (error as Error).message;
		log.error(message);
		void vscode.window.showErrorMessage(message);
		return;
	}

	const incConfig = vscode.workspace.getConfiguration('1c-agy-tools', vscode.Uri.file(root));
	const updateConfigDumpInfo = incConfig.get<boolean>('incrementalSync.updateConfigDumpInfo', false);
	const checkGenerationId = incConfig.get<boolean>('incrementalSync.checkGenerationId', true);
	const autoExportEdt = incConfig.get<boolean>('incrementalSync.autoExportEdt', true);

	const statusByAbsPath = new Map<string, string | undefined>();
	for (const item of existingFiles.values()) {
		const k = process.platform === 'win32' ? item.absolutePath.toLowerCase() : item.absolutePath;
		statusByAbsPath.set(k, item.status);
	}

	const xmlGroups = groups.filter((g) => g.targetKind === 'xml-cfg' || g.targetKind === 'xml-cfe');
	const edtGroups = groups.filter((g) => g.targetKind === 'edt-cfg' || g.targetKind === 'edt-cfe');

	// Подготовим список XML-задач (из XML-групп напрямую и, через автоэкспорт EDT / XML-выгрузку, из EDT-групп)
	const xmlTasks: Array<{
		xmlDir: string;
		loadEntries: PartialLoadInputEntry[];
		extensionName?: string;
		label: string;
	}> = [];

	for (const group of xmlGroups) {
		xmlTasks.push({
			xmlDir: group.sourceRoot,
			loadEntries: group.files.map((f) => {
				const k = process.platform === 'win32' ? f.absolutePath.toLowerCase() : f.absolutePath;
				return { relativePath: f.relativeToSourceRoot, status: statusByAbsPath.get(k) };
			}),
			extensionName: group.extensionName,
			label: group.extensionName ? `XML расширение ${group.extensionName}` : 'XML конфигурация',
		});
	}

	logger.show();

	if (deletedFiles.length > 0) {
		const confirmDel = await vscode.window.showWarningMessage(
			`Обнаружены удалённые файлы (${deletedFiles.length}). Частичная загрузка 1С не удаляет объекты из базы автоматически. Продолжить загрузку изменённых файлов?`,
			{ modal: true },
			'Продолжить'
		);
		if (confirmDel !== 'Продолжить') {
			return;
		}
	}

	for (const group of edtGroups) {
		const objectsSummary = summarizeEdtObjects(group.files);
		const title = group.extensionName ? `EDT расширение ${group.extensionName}` : 'EDT конфигурация';
		log.info(
			`[${title}] Корень: ${group.sourceRoot}\n` +
				`Изменённые объекты (${objectsSummary.length}): ${objectsSummary.join(', ')}\n` +
				`Файлы (${group.files.length}):\n${group.files.map((f) => f.relativeToSourceRoot).join('\n')}`
		);

		let xmlDir = findConfiguredXmlDirForEdtGroup(group, envMap, root);
		if (!xmlDir && autoExportEdt) {
			xmlDir = await vscode.window.withProgress(
				{
					location: vscode.ProgressLocation.Notification,
					title: `1С:EDT экспорт (${title})`,
					cancellable: false,
				},
				() => autoExportEdtGroupToStaging(group, root, envMap)
			);
		}
		if (!xmlDir) {
			const action = await vscode.window.showInformationMessage(
				`${title}: найдено ${group.files.length} изменённых файлов EDT (${objectsSummary.length} объектов). Сводка выведена в журнал «1C-AGY Tools».`,
				'Выбрать XML-каталог выгрузки',
				'Оставить сводку'
			);
			if (action === 'Выбрать XML-каталог выгрузки') {
				const pickedDir = await vscode.window.showOpenDialog({
					canSelectFiles: false,
					canSelectFolders: true,
					canSelectMany: false,
					defaultUri: vscode.Uri.file(root),
					openLabel: 'Выбрать каталог XML-выгрузки (с Configuration.xml)',
				});
				if (pickedDir?.[0]) {
					const candidateDir = pickedDir[0].fsPath;
					if (fssync.existsSync(path.join(candidateDir, 'Configuration.xml'))) {
						xmlDir = candidateDir;
					} else {
						void vscode.window.showWarningMessage(
							`В каталоге «${candidateDir}» не найден Configuration.xml. Загрузка XML пропущена, сводка EDT сохранена в журнале.`
						);
					}
				}
			}
		}

		if (xmlDir) {
			const matchedXmlEntries = mapEdtFilesToExistingXmlFiles(group.files, xmlDir, statusByAbsPath);
			if (matchedXmlEntries.length > 0) {
				xmlTasks.push({
					xmlDir,
					loadEntries: matchedXmlEntries,
					extensionName: group.extensionName,
					label: `${title} -> XML (${path.basename(xmlDir)})`,
				});
			} else {
				log.warn(
					`[${title}] В XML-каталоге ${xmlDir} не найдены соответствующие файлы для изменённых объектов EDT.`
				);
				void vscode.window.showInformationMessage(
					`${title}: соответствующие XML-файлы в «${xmlDir}» не найдены (возможно, нужен экспорт из EDT). Сводка сохранена в журнале.`
				);
			}
		}
	}

	if (xmlTasks.length === 0) {
		if (edtGroups.length > 0) {
			notifyQuiet('Сводка изменённых EDT-объектов выведена в журнал «1C-AGY Tools»');
		}
		return;
	}

	const onecBin = resolve1cv8Executable(root, envMap.get('ONEC_BIN_PATH'));
	if (!onecBin) {
		const msg = 'Не найден исполняемый файл 1cv8 / 1cv8.exe. Задайте ONEC_BIN_PATH в .env или настройку 1c-agy-tools.platform.path.';
		log.error(msg);
		void vscode.window.showErrorMessage(msg);
		return;
	}

	const updateDbCfg = await decideUpdateDb();
	if (updateDbCfg === undefined) {
		return;
	}

	let lockHandle;
	try {
		lockHandle = await acquireExclusiveLock(resolveIbLockPath(root, devConnection), {
			operation: 'incrementalSync.loadChangedFiles',
			targetLabel: xmlTasks.map((t) => t.extensionName ?? 'cfg').join(', '),
		});
	} catch (error) {
		const msg = (error as Error).message;
		log.error(msg);
		void vscode.window.showErrorMessage(msg);
		return;
	}

	const results: Array<{ label: string; ok: boolean; message: string }> = [];
	try {
		if (checkGenerationId) {
			const ibKey = canonicalIbLockKey(devConnection);
			const savedState = await readIbGenerationState(root, ibKey);
			for (const task of xmlTasks) {
				const targetKey = generationTargetKey(task.extensionName);
				const recorded = savedState.targets[targetKey]?.generationId;
				if (!recorded) {
					continue;
				}
				const liveGenId = await queryConfigGenerationId({
					onecBin,
					projectRoot: root,
					connectionString: devConnection,
					ibUser,
					ibPassword,
					extensionName: task.extensionName,
				});
				if (liveGenId && liveGenId !== recorded) {
					const choice = await vscode.window.showWarningMessage(
						`Идентификатор поколения ИБ (${task.label}) изменился снаружи (запомнено: ${recorded.slice(0, 8)}…, в базе: ${liveGenId.slice(0, 8)}…). Продолжить загрузку?`,
						{ modal: true },
						'Продолжить загрузку'
					);
					if (choice !== 'Продолжить загрузку') {
						return;
					}
				}
			}
		}

		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: 'Инкрементальная загрузка 1С',
				cancellable: true,
			},
			async (progress, token) => {
				for (let i = 0; i < xmlTasks.length; i++) {
					if (token.isCancellationRequested) {
						break;
					}
					const task = xmlTasks[i];
					progress.report({
						message: `${task.label} (${i + 1}/${xmlTasks.length})`,
						increment: Math.floor(100 / xmlTasks.length),
					});

					const res = await executeXmlGroupLoad({
						onecBin,
						projectRoot: root,
						xmlDir: task.xmlDir,
						loadEntries: task.loadEntries,
						extensionName: task.extensionName,
						connectionString: devConnection,
						ibUser,
						ibPassword,
						updateDbCfg,
						updateConfigDumpInfo,
						checkGenerationId,
						token,
					});
					results.push({ label: task.label, ...res });
					if (!res.ok) {
						break;
					}
				}
			}
		);
	} finally {
		await lockHandle.release();
	}

	const failed = results.find((r) => !r.ok);
	if (failed) {
		log.error(`Ошибка загрузки [${failed.label}]: ${failed.message}`);
		void vscode.window.showErrorMessage(`Ошибка инкрементальной загрузки (${failed.label}): ${failed.message}`);
		return;
	}

	const summaryText = results.map((r) => `${r.label}: ${r.message}`).join('; ');
	log.info(`Инкрементальная загрузка завершена успешно. ${summaryText}`);

	const listPath = path.join(root, CHANGED_FILES_REL_PATH);
	const listHasContent = fssync.existsSync(listPath) && (await readChangedFilesList(root)).length > 0;
	if (sourceChoice.sourceKind === 'list' || listHasContent) {
		const clearChoice = await vscode.window.showInformationMessage(
			`Инкрементальная загрузка завершена (${summaryText}). Очистить список .agt/changed-files.txt?`,
			'Очистить список',
			'Оставить'
		);
		if (clearChoice === 'Очистить список') {
			await fs.writeFile(listPath, '', 'utf8');
			notifyQuiet('Список .agt/changed-files.txt очищен');
		}
	} else {
		notifyQuiet(`Инкрементальная загрузка завершена (${results.length} групп)`);
	}
}

/** Значение настройки `cf.load.updateDb`; неизвестное значение считается вопросом. */
export function updateDbSetting(): UpdateDbAfterLoad {
	const value = vscode.workspace
		.getConfiguration('1c-agy-tools')
		.get<string>(UPDATE_DB_AFTER_LOAD_SETTING_KEY, 'ask');
	return value === 'always' || value === 'never' ? value : 'ask';
}

/**
 * Обновлять ли конфигурацию БД тем же вызовом; `undefined` — пользователь отменил выбор.
 *
 * @param opts - Опции выполнения команды (их отсутствие означает интерактивный запуск)
 */
export async function decideUpdateDb(opts?: CommandExecutionOptions): Promise<boolean | undefined> {
	const decision = resolveUpdateDb(updateDbSetting(), opts?.updateDb, opts === undefined);
	if (decision !== 'ask') {
		return decision === 'update';
	}

	const update = {
		label: 'Загрузить и обновить конфигурацию БД',
		detail: 'Изменения кода и структуры применяются к базе тем же запуском',
		updateDb: true,
	};
	const loadOnly = {
		label: 'Только загрузить',
		detail: 'Конфигурация БД останется прежней до команды «Обновить конфигурацию в ИБ»',
		updateDb: false,
	};
	const picked = await vscode.window.showQuickPick([update, loadOnly], {
		title: 'Загрузка конфигурации',
		placeHolder: `Постоянный выбор задаётся настройкой 1c-agy-tools.${UPDATE_DB_AFTER_LOAD_SETTING_KEY}`,
	});
	return picked?.updateDb;
}

/**
 * Регистрирует подписку отслеживания сохранённых файлов и команды инкрементальной загрузки.
 */
export function registerIncrementalSyncFeature(_context: vscode.ExtensionContext): vscode.Disposable[] {
	const saveWatcher = vscode.workspace.onDidSaveTextDocument((document) => {
		if (!isWorkspaceTrusted()) {
			return;
		}
		if (document.uri.scheme !== 'file') {
			return;
		}
		const trackEnabled = vscode.workspace
			.getConfiguration('1c-agy-tools', document.uri)
			.get<boolean>('incrementalSync.trackSavedFiles', false);
		if (!trackEnabled) {
			return;
		}
		if (!is1CMetadataSourceFile(document.uri.fsPath)) {
			return;
		}
		const root = projectOf(document.uri) ?? currentRoot();
		if (!root || !isSameOrInside(root, document.uri.fsPath)) {
			return;
		}

		saveQueue = saveQueue
			.then(() => appendSavedFileToList(root, document.uri.fsPath))
			.catch((error: unknown) => {
				log.warn(`Не удалось обновить ${CHANGED_FILES_REL_PATH}: ${(error as Error).message}`);
			});
	});

	return [
		saveWatcher,
		vscode.commands.registerCommand('1c-agy-tools.configuration.showChangedFiles', showChangedFilesCommand),
		vscode.commands.registerCommand('1c-agy-tools.configuration.clearChangedFilesList', clearChangedFilesListCommand),
		vscode.commands.registerCommand('1c-agy-tools.configuration.loadChangedFiles', loadChangedFilesCommand),
	];
}
