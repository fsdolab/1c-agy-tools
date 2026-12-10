/**
 * Инкрементальная загрузка/обновление конфигурации и расширений 1С
 * по изменённым файлам (Git diff / `.1cpt/changed-files.txt`) нативно через `1cv8 DESIGNER`
 * без обязательного `vrunner` / `oscript`.
 *
 * @module incrementalSync
 */

import { spawn } from 'node:child_process';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { parseDotEnv } from '../../shared/dotEnv';
import { resolveGitDirectory } from '../../shared/gitHead';
import { logger } from '../../shared/logger';
import { notifyQuiet } from '../../shared/notify';
import { platformBinaryFileName, resolvePlatformBinaryInRoots } from '../../shared/platformBinary';
import { projectPlatformRoots } from '../../shared/platformSettings';
import { decodeProcessOutput } from '../../shared/processOutput';
import { resolveProjectLayout, type SourceRoot } from '../../shared/projectLayout';
import { currentRoot, projectOf } from '../../shared/workspaceProjects';
import { ensureWorkspaceTrusted, isWorkspaceTrusted } from '../../shared/workspaceTrust';
import { maskSecrets } from '../repoSync/repoSyncCore';
import {
	assertSafeDevIbConnection,
	buildIncrementalLoadDesignerArgs,
	formatLoadConfigFilesList,
	formatRelativePathFor1cv8,
	groupChangedFilesBy1CSource,
	is1CMetadataSourceFile,
	maskDesignerArgsForLog,
	parseChangedFilesListText,
	parseGitDiffNameStatus,
	parseGitPorcelainStatus,
	type GitChangedFileEntry,
	type IncrementalFileGroup,
	type IncrementalSourceRoot,
	type IncrementalTargetKind,
} from './incrementalSyncCore';
import { decideUpdateDb } from './updateDbDecision';

export const CHANGED_FILES_REL_PATH = '.1cpt/changed-files.txt';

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

/** Последовательная очередь записи в `.1cpt/changed-files.txt` для защиты от гонок при сохранении. */
let saveQueue: Promise<void> = Promise.resolve();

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
		});

		const timer = setTimeout(() => {
			timedOut = true;
			child.kill();
		}, timeoutMs);

		const cancelDisposable = token?.onCancellationRequested(() => {
			cancelled = true;
			child.kill();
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
 * Читает список путей из `<root>/.1cpt/changed-files.txt`.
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
 * Записывает относительный путь сохранённого файла в `<root>/.1cpt/changed-files.txt` (без дубликатов).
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
	edtFiles: readonly { relativeToSourceRoot: string }[],
	xmlDir: string
): string[] {
	const matched: string[] = [];
	const seen = new Set<string>();

	const addIfExists = (relPath: string): void => {
		const fullPath = path.join(xmlDir, relPath);
		if (!fssync.existsSync(fullPath)) {
			return;
		}
		const normalized = relPath.replace(/\\/g, '/');
		const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
		if (!seen.has(key)) {
			seen.add(key);
			matched.push(normalized);
		}
	};

	for (const file of edtFiles) {
		const norm = file.relativeToSourceRoot.replace(/\\/g, '/');
		if (!norm.startsWith('src/')) {
			continue;
		}
		const withoutSrc = norm.slice('src/'.length);
		const parts = withoutSrc.split('/').filter(Boolean);
		if (parts.length < 2) {
			continue;
		}
		const metaKind = parts[0];
		const objectName = parts[1];

		if (metaKind === 'Configuration' && parts[1] === 'Configuration.mdo') {
			addIfExists('Configuration.xml');
			continue;
		}

		// Описание объекта в XML-выгрузке конфигуратора: <MetaKind>/<ObjectName>.xml
		addIfExists(`${metaKind}/${objectName}.xml`);

		// Модули и формы: в EDT лежат в src/<Kind>/<Obj>/<Module>.bsl или Forms/<Form>/...
		if (parts[parts.length - 1].toLowerCase().endsWith('.bsl')) {
			const bslBase = path.posix.basename(parts[parts.length - 1], '.bsl');
			if (parts[2] === 'Forms' && parts.length >= 4) {
				addIfExists(`${metaKind}/${objectName}/Forms/${parts[3]}.xml`);
				addIfExists(`${metaKind}/${objectName}/Forms/${parts[3]}/Ext/Form.xml`);
				addIfExists(`${metaKind}/${objectName}/Forms/${parts[3]}/Ext/Form/Module.bsl`);
			} else if (parts[2] === 'Commands' && parts.length >= 4) {
				addIfExists(`${metaKind}/${objectName}/Commands/${parts[3]}/Ext/CommandModule.bsl`);
			} else {
				addIfExists(`${metaKind}/${objectName}/Ext/${bslBase}.bsl`);
			}
		} else if (parts[2] === 'Forms' && parts.length >= 4) {
			addIfExists(`${metaKind}/${objectName}/Forms/${parts[3]}.xml`);
			addIfExists(`${metaKind}/${objectName}/Forms/${parts[3]}/Ext/Form.xml`);
		} else if (parts[2] === 'Templates' && parts.length >= 4) {
			addIfExists(`${metaKind}/${objectName}/Templates/${parts[3]}.xml`);
			addIfExists(`${metaKind}/${objectName}/Templates/${parts[3]}/Ext/Template.xml`);
		}
	}

	return matched;
}

/**
 * Выполняет загрузку одной XML-группы через `1cv8 DESIGNER /LoadConfigFromFiles ... -files ...`.
 */
async function executeXmlGroupLoad(options: {
	onecBin: string;
	projectRoot: string;
	xmlDir: string;
	relativeFiles: readonly string[];
	extensionName?: string;
	connectionString: string;
	ibUser?: string;
	ibPassword?: string;
	updateDbCfg: boolean;
	token?: vscode.CancellationToken;
}): Promise<{ ok: boolean; message: string }> {
	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-inc-'));
	const filesListPath = path.join(tmpDir, 'files.txt');
	const outLogPath = path.join(tmpDir, 'designer.log');

	try {
		const formattedFiles = options.relativeFiles.map((rel) => formatRelativePathFor1cv8(rel, process.platform));
		const filesContent = formatLoadConfigFilesList(formattedFiles, {
			pathSeparator: process.platform === 'win32' ? '\\' : '/',
		});
		await fs.writeFile(filesListPath, filesContent, 'utf8');

		const args = buildIncrementalLoadDesignerArgs({
			connectionString: options.connectionString,
			ibUser: options.ibUser,
			ibPassword: options.ibPassword,
			xmlDir: options.xmlDir,
			filesListPath,
			extensionName: options.extensionName,
			updateDbCfg: options.updateDbCfg,
			outLogPath,
		});

		const maskedCmd = maskDesignerArgsForLog(args, [options.ibPassword])
			.map((part) => (/\s/.test(part) ? `"${part}"` : part))
			.join(' ');
		log.info(`Запуск инкрементальной загрузки: "${options.onecBin}" ${maskedCmd}`);
		log.info(`Список -files (${formattedFiles.length} шт.):\n${filesContent}`);

		const result = await runSpawnWithTimeout(
			options.onecBin,
			args,
			options.projectRoot,
			DESIGNER_TIMEOUT_MS,
			options.token
		);

		let logText = '';
		if (fssync.existsSync(outLogPath)) {
			try {
				const rawBytes = await fs.readFile(outLogPath);
				logText = maskSecrets(decodeProcessOutput(rawBytes), [options.ibPassword]).trim();
			} catch (err) {
				log.warn(`Не удалось прочитать лог конфигуратора ${outLogPath}: ${(err as Error).message}`);
			}
		}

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
			return { ok: false, message: 'Загрузка отменена пользователем.' };
		}
		if (result.timedOut) {
			return { ok: false, message: 'Превышен таймаут выполнения 1cv8 DESIGNER.' };
		}
		if (result.exitCode !== 0) {
			const tail = logText ? `: ${logText.split(/\r?\n/).slice(-3).join(' | ')}` : '';
			return { ok: false, message: `1cv8 DESIGNER завершился с кодом ${result.exitCode}${tail}` };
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
 * Команда: показать изменённые файлы 1С (Git + `.1cpt/changed-files.txt`).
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
 * Команда: очистить список `.1cpt/changed-files.txt`.
 */
async function clearChangedFilesListCommand(): Promise<void> {
	const root = currentRoot();
	if (!root) {
		void vscode.window.showInformationMessage('Откройте проект 1С в рабочей области.');
		return;
	}

	const listPath = path.join(root, CHANGED_FILES_REL_PATH);
	if (!fssync.existsSync(listPath)) {
		notifyQuiet('Список .1cpt/changed-files.txt уже пуст');
		return;
	}

	await fs.writeFile(listPath, '', 'utf8');
	notifyQuiet('Список изменённых файлов .1cpt/changed-files.txt очищен');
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
			label: 'Список .1cpt/changed-files.txt',
			description: 'Файлы из .1cpt/changed-files.txt',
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
	const ibUser = envMap.get('DEV_IB_USER');
	const ibPassword = envMap.get('DEV_IB_PASSWORD');

	const xmlGroups = groups.filter((g) => g.targetKind === 'xml-cfg' || g.targetKind === 'xml-cfe');
	const edtGroups = groups.filter((g) => g.targetKind === 'edt-cfg' || g.targetKind === 'edt-cfe');

	// Подготовим список XML-задач (из XML-групп напрямую и, при наличии XML-выгрузки, из EDT-групп)
	const xmlTasks: Array<{
		xmlDir: string;
		relativeFiles: string[];
		extensionName?: string;
		label: string;
	}> = [];

	for (const group of xmlGroups) {
		xmlTasks.push({
			xmlDir: group.sourceRoot,
			relativeFiles: group.files.map((f) => f.relativeToSourceRoot),
			extensionName: group.extensionName,
			label: group.extensionName ? `XML расширение ${group.extensionName}` : 'XML конфигурация',
		});
	}

	logger.show();

	for (const group of edtGroups) {
		const objectsSummary = summarizeEdtObjects(group.files);
		const title = group.extensionName ? `EDT расширение ${group.extensionName}` : 'EDT конфигурация';
		log.info(
			`[${title}] Корень: ${group.sourceRoot}\n` +
				`Изменённые объекты (${objectsSummary.length}): ${objectsSummary.join(', ')}\n` +
				`Файлы (${group.files.length}):\n${group.files.map((f) => f.relativeToSourceRoot).join('\n')}`
		);

		let xmlDir = findConfiguredXmlDirForEdtGroup(group, envMap, root);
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
			const matchedXmlFiles = mapEdtFilesToExistingXmlFiles(group.files, xmlDir);
			if (matchedXmlFiles.length > 0) {
				xmlTasks.push({
					xmlDir,
					relativeFiles: matchedXmlFiles,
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

	// Жёсткая защита перед любым запуском 1cv8: запрещаем *-STR и SYNC_IB_CONNECTION
	try {
		assertSafeDevIbConnection(devConnection, syncConnection);
	} catch (error) {
		const message = (error as Error).message;
		log.error(message);
		void vscode.window.showErrorMessage(message);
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

	const results: Array<{ label: string; ok: boolean; message: string }> = [];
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
					relativeFiles: task.relativeFiles,
					extensionName: task.extensionName,
					connectionString: devConnection,
					ibUser,
					ibPassword,
					updateDbCfg,
					token,
				});
				results.push({ label: task.label, ...res });
				if (!res.ok) {
					break;
				}
			}
		}
	);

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
			`Инкрементальная загрузка завершена (${summaryText}). Очистить список .1cpt/changed-files.txt?`,
			'Очистить список',
			'Оставить'
		);
		if (clearChoice === 'Очистить список') {
			await fs.writeFile(listPath, '', 'utf8');
			notifyQuiet('Список .1cpt/changed-files.txt очищен');
		}
	} else {
		notifyQuiet(`Инкрементальная загрузка завершена (${results.length} групп)`);
	}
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
