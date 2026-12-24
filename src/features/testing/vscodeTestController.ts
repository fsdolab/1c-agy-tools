/**
 * Тонкий контроллер панели тестирования VS Code (`TestController`),
 * команда настройки фреймворков (`1c-agy-tools.test.configure`) и утилиты раскладки.
 * (`0 sync_fs`).
 *
 * @module testing/vscodeTestController
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { BUILD_SUBDIRS, DEFAULT_PATHS, DEFAULT_TESTING } from '../../shared/runtime/conventions';
import { environmentLabel } from '../../shared/runtime/envConfigStore';
import { decodeProcessOutput } from '../../shared/runtime/processExecutor';
import { logger, notifyQuiet } from '../../shared/runtime/structuredLogger';
import type { StructuredCommandResult } from '../../shared/runtime/executionContracts';
import {
	runCancellableCommand,
	type CancellableProcessResult,
	type ProgramCall,
} from '../../shared/runtime/vscodeProcessRunner';
import { currentRoot, onDidChangeCurrentProject, onDidChangeProjects, runWithProject } from '../../shared/workspace/activeProjectState';
import { configurationScope, CONVENTIONAL_PATHS, projectPaths, resolveProjectLayout } from '../../shared/workspace/layoutScanner';
import {
	configurationWriteTarget,
	ensureWorkspaceTrusted,
	onDidChangeProjectLayout,
	projectConfiguration,
} from '../../shared/workspace/projectContextAdapter';
import { sameProjectRoot, type ProjectScanRoot } from '../../shared/workspace/projectDiscovery';
import { readYaxunitExitCode } from '../../shared/yaxunitDirectCore';
import { findProjectFiles, isOutsideScanRoot, projectScanRootOf } from '../artifacts/artifactsCore';
import { acquireExclusiveLock, resolveIbLockPath, type ExclusiveLockHandle } from '../configuration/ibExecutionGuard';
import { EdtCommandError } from '../edt/edtCliEngine';
import { maskSecrets } from '../repoSync/repoSyncCore';
import {
	invalidateBslTestScannerCache,
	scanBslTestFile,
	type DiscoveredFile,
} from './core/bslTestScanner';
import { invalidateGherkinScannerCache, scanFeatureFile } from './core/gherkinScanner';
import { parseCucumberJson, parseJUnitXml, type JUnitCase } from './core/reportParsers';
import {
	RunQueue,
	buildCaseDescriptors,
	caseSortKey,
	directoryNodeFsPath,
	directoryNodeId,
	directorySortKey,
	fileItemId,
	fileSortKey,
	formatLaunchPreface,
	frameworkRootId,
	type AdapterRunPlan,
	type AdapterRunStep,
	type FileTreeLocation,
	type ReportTarget,
	type RunUnit as CoreRunUnit,
	type TestFrameworkAdapter as CoreTestFrameworkAdapter,
	type TestFrameworkId,
} from './core/testPlanScheduler';
import { mapResults, routeReportCases, type KnownCase, type MappedResult, type RoutableFile } from './core/testResultCorrelator';
import { VanessaAdapter } from './vanessaNativeRunner';
import { YaxunitAdapter } from './yaxunitNativeRunner';

export type { AdapterRunPlan, AdapterRunStep, FileTreeLocation, TestFrameworkId };
export type RunUnit = CoreRunUnit<vscode.Uri>;
export type TestFrameworkAdapter = CoreTestFrameworkAdapter<vscode.Uri>;

const log = logger.scope('testing');

const ERROR_OUTPUT_TAIL_LENGTH = 4096;
const REBUILD_DEBOUNCE_MS = 400;

// ---------------------------------------------------------------------------
// Testing adapter & glob base utilities
// ---------------------------------------------------------------------------

/**
 * Нормализует базовый каталог из настройки для использования в glob-паттерне.
 */
export function normalizeGlobBase(configured: string): string {
	let base = configured.trim().replaceAll('\\', '/');
	while (base.startsWith('./')) {
		base = base.slice(2);
	}
	base = base.replace(/\/+$/, '');
	if (base === '' || base === '.') {
		return '*';
	}
	return base;
}

/**
 * Каталоги активной конфигурации и её расширений (EDT) как базы для glob.
 */
export async function activeSourceGlobBases(runtime: ProjectRuntimeContext): Promise<string[]> {
	const workspaceRoot = runtime.getWorkspaceRoot();
	if (!workspaceRoot) {
		return [];
	}

	const scope = await configurationScope(workspaceRoot);
	const roots = [...(scope.configuration ? [scope.configuration] : []), ...scope.extensions];
	return roots
		.filter((root) => root.format === 'edt')
		.map((root) => normalizeGlobBase(path.relative(workspaceRoot, root.dir).split(path.sep).join('/')));
}

/**
 * Каталоги проектов EDT с тестовыми обработками как базы для glob.
 */
export async function testProcessorGlobBases(runtime: ProjectRuntimeContext): Promise<string[]> {
	const workspaceRoot = runtime.getWorkspaceRoot();
	if (!workspaceRoot) {
		return [];
	}

	const layout = await resolveProjectLayout(workspaceRoot);
	return layout.testProcessors
		.filter((root) => root.format === 'edt' && root.kind === 'processor')
		.map((root) => normalizeGlobBase(path.relative(workspaceRoot, root.dir).split(path.sep).join('/')))
		.filter((base, index, all) => all.indexOf(base) === index);
}

/**
 * Вычисляет сегменты каталогов между базовым каталогом тестов и файлом.
 */
export function directorySegments(
	fileFsPath: string,
	baseSetting: string,
	workspaceRoot: string
): string[] {
	const base = normalizeGlobBase(baseSetting);
	const baseFsPath = base === '*' ? workspaceRoot : path.join(workspaceRoot, base);
	const relative = path.relative(baseFsPath, path.dirname(fileFsPath));
	if (relative === '' || relative === '.' || relative.startsWith('..') || path.isAbsolute(relative)) {
		return [];
	}
	return relative.split(/[\\/]/).filter((segment) => segment.length > 0);
}

/**
 * Проверяет, есть ли в рабочей области исходники основной конфигурации.
 */
export async function hasConfigurationSources(runtime: ProjectRuntimeContext): Promise<boolean> {
	const workspaceRoot = runtime.getWorkspaceRoot();
	if (!workspaceRoot) {
		return false;
	}
	return (await resolveProjectLayout(workspaceRoot)).configuration !== undefined;
}

// ---------------------------------------------------------------------------
// TestingController
// ---------------------------------------------------------------------------

/** Параметры {@link TestingController}. */
export interface TestingControllerOptions {
	/** Идентификатор контроллера панели тестирования. */
	id?: string;
	/** Каталоги, которые проекту не принадлежат. */
	scanRootOf?: (root: string) => Promise<ProjectScanRoot>;
}

interface FileEntry {
	item: vscode.TestItem;
	adapter: TestFrameworkAdapter;
	resolved: boolean;
}

interface RequestUnit {
	entry: FileEntry;
	caseNames?: string[];
	tags?: string[];
}

function frameworkTag(adapterId: TestFrameworkId): vscode.TestTag {
	return new vscode.TestTag(frameworkRootId(adapterId));
}

function getExcludeSegments(root: string): string[] {
	const configured = projectConfiguration(root).get<string[]>('test.exclude');
	const segments = Array.isArray(configured)
		? configured.filter((segment): segment is string => typeof segment === 'string' && segment.length > 0)
		: ['build'];
	return [...new Set([...segments, '.git'])];
}

function sameRoot(left: string | undefined, right: string | undefined): boolean {
	return left === undefined || right === undefined ? left === right : sameProjectRoot(left, right);
}

function missingRunnerHint(result: { stdout: string; stderr: string; exitCode: number }): string {
	const output = result.stdout + result.stderr;
	const notFound =
		result.exitCode === 9009 ||
		result.exitCode === 127 ||
		/is not recognized|не является внутренней|command not found/i.test(output);
	if (!notFound) {
		return '';
	}
	return '\nПохоже, раннер тестов не найден. Проверьте настройки запуска тестов в профиле проекта.';
}

function missingDependencyHint(result: { stdout: string; stderr: string }): string {
	const match = /Библиотека не найдена:?\s*['"«]?([\wа-яёА-ЯЁ.\-]+)/i.exec(result.stdout + result.stderr);
	if (!match) {
		return '';
	}
	return `\nНе найдена библиотека «${match[1]}», которую используют тесты.`;
}

function invalidateScannerCaches(fsPath: string): void {
	invalidateBslTestScannerCache(fsPath);
	invalidateGherkinScannerCache(fsPath);
}

async function runActionStep(step: AdapterRunStep): Promise<CancellableProcessResult> {
	try {
		await step.run?.();
		return { success: true, stdout: '', stderr: '', exitCode: 0, cancelled: false };
	} catch (error) {
		return {
			success: false,
			stdout: '',
			stderr: error instanceof Error ? error.message : String(error),
			exitCode: error instanceof EdtCommandError ? error.exitCode : 1,
			cancelled: false,
		};
	}
}

/**
 * Тонкий контроллер панели тестирования VS Code (`TestController`).
 */
export class TestingController implements vscode.Disposable {
	private readonly controller: vscode.TestController;
	private readonly queue = new RunQueue();
	private readonly disposables: vscode.Disposable[] = [];
	private watchers: vscode.FileSystemWatcher[] = [];
	private readonly files = new Map<string, FileEntry>();
	private readonly caseMethodNames = new Map<string, string>();
	private readonly caseGroupNames = new Map<string, string>();
	private readonly fileLabels = new Map<string, string>();
	private runCounter = 0;
	private rebuildTimer: ReturnType<typeof setTimeout> | undefined;
	private rebuildChain: Promise<void> = Promise.resolve();
	private activeRuns = 0;
	private rebuildPending = false;
	private projectRoot: string | undefined;
	private treeRoot: string | undefined;
	private readonly scanRootOf: (root: string) => Promise<ProjectScanRoot>;

	constructor(
		private readonly adapters: TestFrameworkAdapter[],
		private readonly runtime: ProjectRuntimeContext,
		private readonly isProjectRef: { current: boolean },
		options: TestingControllerOptions = {}
	) {
		this.projectRoot = currentRoot();
		this.scanRootOf = options.scanRootOf ?? projectScanRootOf;
		this.controller = vscode.tests.createTestController(options.id ?? '1c-agy-tools-tests', '1С: Тесты');
		this.controller.refreshHandler = () => this.enqueueRebuild();
		this.controller.resolveHandler = (item) => {
			if (!item) {
				return this.enqueueRebuild();
			}
			const entry = this.files.get(item.id);
			if (entry) {
				return this.resolveFile(entry);
			}
		};

		this.controller.createRunProfile(
			'Запуск',
			vscode.TestRunProfileKind.Run,
			(request, token) => this.runHandler(request, token),
			true
		);

		this.disposables.push(
			this.controller,
			this.runtime.onDidChangeRuntimeState(() => this.showLaunch()),
			this.runtime.onDidChangeActiveEnvironment(() => this.showLaunch())
		);
	}

	private launchDescription(_adapter: TestFrameworkAdapter): string | undefined {
		const root = this.treeRoot ?? this.projectRoot;
		if (root === undefined) {
			return undefined;
		}
		return runWithProject(root, () => {
			const summary = this.runtime.launchSummary();
			const env = this.runtime.activeEnvironment();
			const hasEnvironment = env.files.length > 0 || env.id !== undefined;
			const ibLabel = summary.infobaseName ?? summary.connect;
			const parts = [
				ibLabel ? `ИБ: ${ibLabel}` : '',
				hasEnvironment ? `окружение: ${environmentLabel(env.id, env.files)}` : '',
			].filter(Boolean);
			return parts.length > 0 ? parts.join(', ') : undefined;
		});
	}

	private showLaunch(): void {
		for (const adapter of this.adapters) {
			const item = this.controller.items.get(frameworkRootId(adapter.id));
			if (item) {
				item.description = this.launchDescription(adapter);
			}
		}
	}

	private launchForRun<T extends { entry: FileEntry }>(
		root: string,
		units: T[]
	): Promise<{ header?: string; units: T[]; refused: { unit: T; problem: string }[] }> {
		return runWithProject(root, async () => {
			const environmentProblem = this.runtime.environmentProblem();
			const allowed: T[] = [];
			const refused: { unit: T; problem: string }[] = [];
			for (const unit of units) {
				if (environmentProblem === undefined) {
					allowed.push(unit);
				} else {
					refused.push({ unit, problem: environmentProblem });
				}
			}
			const frameworkIds = [...new Set(allowed.map((unit) => unit.entry.adapter.id))];
			const body = await formatLaunchPreface(this.runtime, root, frameworkIds);
			return {
				header: body === '' ? undefined : `${body}\r\n`,
				units: allowed,
				refused,
			};
		});
	}

	public get root(): string | undefined {
		return this.projectRoot;
	}

	public setProject(root: string | undefined): void {
		if (sameRoot(root, this.projectRoot)) {
			return;
		}
		this.projectRoot = root;
		this.scheduleRebuild();
	}

	public scheduleRebuild(): void {
		if (this.activeRuns > 0) {
			this.rebuildPending = true;
			return;
		}
		if (this.rebuildTimer) {
			clearTimeout(this.rebuildTimer);
		}
		this.rebuildTimer = setTimeout(() => {
			this.rebuildTimer = undefined;
			void this.enqueueRebuild();
		}, REBUILD_DEBOUNCE_MS);
	}

	public enqueueRebuild(): Promise<void> {
		if (this.activeRuns > 0) {
			this.rebuildPending = true;
			return Promise.resolve();
		}
		const result = this.rebuildChain.then(() => this.rebuild());
		this.rebuildChain = result.catch((error) => {
			log.error(`Пересборка дерева тестов не удалась: ${(error as Error).message}`);
		});
		return result;
	}

	private enqueueMutation(mutation: () => Promise<void>): void {
		if (this.activeRuns > 0) {
			this.rebuildPending = true;
			return;
		}
		this.rebuildChain = this.rebuildChain.then(mutation).catch((error) => {
			log.warn(`Мутация дерева тестов не удалась: ${(error as Error).message}`);
		});
	}

	private async rebuild(): Promise<void> {
		const root = this.projectRoot;
		if (
			!this.isProjectRef.current ||
			!root ||
			!projectConfiguration(root).get<boolean>('test.panelEnabled', true)
		) {
			this.clearTree();
			return;
		}

		await runWithProject(root, () => this.discover(root));
	}

	private async discover(root: string): Promise<void> {
		const scanRoot = await this.scanRootOf(root);
		const excludeSegments = getExcludeSegments(root);
		const startedAt = Date.now();

		const enabled = await Promise.all(this.adapters.map((adapter) => adapter.isEnabled()));
		const jobs = (
			await Promise.all(
				this.adapters
					.filter((_, index) => enabled[index])
					.map(async (adapter) => {
						const globs = await adapter.getIncludeGlobs();
						return globs.map((glob) => ({ adapter, glob }));
					})
			)
		).flat();

		const discovered = await Promise.all(
			jobs.map(async ({ adapter, glob }) => {
				const uris = await findProjectFiles(scanRoot, glob, excludeSegments);
				const classified = await Promise.all(
					uris.map(async (uri) => ({ uri, location: await this.classifyTestFile(adapter, uri, scanRoot) }))
				);
				return { adapter, glob, classified };
			})
		);

		if (!sameRoot(root, this.projectRoot)) {
			return;
		}

		this.disposeWatchers();

		if (!sameRoot(root, this.treeRoot)) {
			this.files.clear();
			this.controller.items.replace([]);
			this.treeRoot = root;
		}

		const nextFileIds = new Set<string>();
		for (const { adapter, glob, classified } of discovered) {
			for (const { uri, location } of classified) {
				if (location) {
					nextFileIds.add(fileItemId(adapter.id, uri.toString()));
					this.addFileNode(adapter, location, uri);
				}
			}

			const watcher = vscode.workspace.createFileSystemWatcher(
				new vscode.RelativePattern(vscode.Uri.file(root), glob)
			);
			watcher.onDidCreate((uri) =>
				this.enqueueFileMutation(root, () => {
					invalidateScannerCaches(uri.fsPath);
					return this.registerFile(adapter, uri, scanRoot);
				})
			);
			watcher.onDidChange((uri) =>
				this.enqueueFileMutation(root, () => {
					invalidateScannerCaches(uri.fsPath);
					return this.onFileChanged(adapter, uri, scanRoot);
				})
			);
			watcher.onDidDelete((uri) =>
				this.enqueueFileMutation(root, async () => {
					invalidateScannerCaches(uri.fsPath);
					this.removeFile(adapter, uri);
				})
			);
			this.watchers.push(watcher);
		}

		for (const entry of [...this.files.values()]) {
			if (!nextFileIds.has(entry.item.id) && entry.item.uri) {
				this.removeFile(entry.adapter, entry.item.uri);
			}
		}

		log.debug(`Дерево тестов построено: файлов ${this.files.size} за ${Date.now() - startedAt} мс`);
	}

	private clearTree(): void {
		this.disposeWatchers();
		this.files.clear();
		this.controller.items.replace([]);
		this.treeRoot = undefined;
	}

	private enqueueFileMutation(root: string, mutation: () => Promise<void>): void {
		this.enqueueMutation(async () => {
			if (sameRoot(root, this.treeRoot)) {
				await runWithProject(root, mutation);
			}
		});
	}

	private async registerFile(adapter: TestFrameworkAdapter, uri: vscode.Uri, scanRoot: ProjectScanRoot): Promise<void> {
		const location = await this.classifyTestFile(adapter, uri, scanRoot);
		if (!location) {
			this.removeFile(adapter, uri);
			return;
		}
		this.addFileNode(adapter, location, uri);
	}

	private async classifyTestFile(
		adapter: TestFrameworkAdapter,
		uri: vscode.Uri,
		scanRoot: ProjectScanRoot
	): Promise<FileTreeLocation | undefined> {
		if (isOutsideScanRoot(scanRoot, uri.fsPath, getExcludeSegments(scanRoot.root))) {
			return undefined;
		}

		if (adapter.isTestFile) {
			if (adapter instanceof YaxunitAdapter) {
				try {
					const parsed = await scanBslTestFile(uri.fsPath, 'yaxunit');
					if (!parsed) {
						return undefined;
					}
				} catch (error) {
					log.warn(`Не удалось прочитать ${uri.fsPath}: ${(error as Error).message}`);
					return undefined;
				}
			} else {
				let content: string;
				try {
					const bytes = await vscode.workspace.fs.readFile(uri);
					content = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
				} catch (error) {
					log.warn(`Не удалось прочитать ${uri.fsPath}: ${(error as Error).message}`);
					return undefined;
				}
				if (!adapter.isTestFile(content)) {
					return undefined;
				}
			}
		}

		return adapter.describeFileLocation(uri, scanRoot.root);
	}

	private addFileNode(
		adapter: TestFrameworkAdapter,
		location: FileTreeLocation,
		uri: vscode.Uri
	): void {
		const parent = this.ensureDirectoryChain(adapter, uri, location.segments);
		const id = fileItemId(adapter.id, uri.toString());
		const label = location.label ?? path.basename(uri.fsPath);
		let entry = this.files.get(id);

		if (!entry) {
			const item = this.controller.createTestItem(id, label, uri);
			item.tags = [frameworkTag(adapter.id)];
			item.canResolveChildren = true;
			parent.children.add(item);
			entry = { item, adapter, resolved: false };
			this.files.set(id, entry);
		} else {
			entry.item.label = label;
		}
		entry.item.sortText = fileSortKey(location.segments, label);
	}

	private async resolveFile(entry: FileEntry, force = false): Promise<void> {
		if (entry.resolved && !force) {
			return;
		}
		const uri = entry.item.uri;
		if (!uri) {
			return;
		}

		entry.item.busy = true;
		try {
			let discovered: DiscoveredFile | undefined;
			try {
				if (entry.adapter instanceof YaxunitAdapter) {
					const parsed = await scanBslTestFile(uri.fsPath, 'yaxunit');
					discovered = parsed ? { ...parsed, label: entry.adapter.reportLabelForPath(uri.fsPath) } : undefined;
				} else if (entry.adapter instanceof VanessaAdapter) {
					discovered = await scanFeatureFile(uri.fsPath);
				} else {
					const bytes = await vscode.workspace.fs.readFile(uri);
					const content = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
					discovered = entry.adapter.parseFile(content, uri);
				}
			} catch (error) {
				log.warn(`Не удалось прочитать ${uri.fsPath}: ${(error as Error).message}`);
				discovered = undefined;
			}

			if (this.files.get(entry.item.id) !== entry) {
				return;
			}

			if (discovered?.labelLine !== undefined) {
				entry.item.range = new vscode.Range(discovered.labelLine, 0, discovered.labelLine, 0);
			}
			if (discovered?.label) {
				this.fileLabels.set(entry.item.id, discovered.label);
			} else {
				this.fileLabels.delete(entry.item.id);
			}

			const fileKey = entry.item.sortText ?? '';
			const descriptors = buildCaseDescriptors(entry.adapter.id, uri.toString(), discovered?.cases ?? []);
			const children = descriptors.map((descriptor) => {
				const child = this.controller.createTestItem(descriptor.id, descriptor.name, uri);
				child.range = new vscode.Range(descriptor.line, 0, descriptor.line, 0);
				child.sortText = caseSortKey(fileKey, descriptor.sortText);
				child.tags = [frameworkTag(entry.adapter.id), ...(descriptor.tags ?? []).map((tag) => new vscode.TestTag(tag))];
				if (descriptor.methodName && descriptor.methodName !== descriptor.name) {
					this.caseMethodNames.set(descriptor.id, descriptor.methodName);
				} else {
					this.caseMethodNames.delete(descriptor.id);
				}
				if (descriptor.groupName) {
					child.description = descriptor.groupName;
					this.caseGroupNames.set(descriptor.id, descriptor.groupName);
				} else {
					this.caseGroupNames.delete(descriptor.id);
				}
				return child;
			});
			entry.item.children.replace(children);
			entry.resolved = true;
			entry.item.canResolveChildren = false;
		} finally {
			entry.item.busy = false;
		}
	}

	private async onFileChanged(adapter: TestFrameworkAdapter, uri: vscode.Uri, scanRoot: ProjectScanRoot): Promise<void> {
		const id = fileItemId(adapter.id, uri.toString());
		const existing = this.files.get(id);
		if (existing) {
			this.controller.invalidateTestResults(existing.item);
		}
		await this.registerFile(adapter, uri, scanRoot);
		const entry = this.files.get(id);
		if (entry?.resolved) {
			await this.resolveFile(entry, true);
		}
	}

	private removeFile(adapter: TestFrameworkAdapter, uri: vscode.Uri): void {
		const id = fileItemId(adapter.id, uri.toString());
		const entry = this.files.get(id);
		if (!entry || !this.files.delete(id)) {
			return;
		}

		let current: vscode.TestItem | undefined = entry.item;
		while (current) {
			const parent: vscode.TestItem | undefined = current.parent;
			if (parent) {
				parent.children.delete(current.id);
				current = parent.children.size === 0 ? parent : undefined;
			} else {
				if (current.children.size === 0) {
					this.controller.items.delete(current.id);
				}
				current = undefined;
			}
		}
	}

	private ensureDirectoryChain(
		adapter: TestFrameworkAdapter,
		fileUri: vscode.Uri,
		segments: string[]
	): vscode.TestItem {
		let parent = this.ensureRoot(adapter);
		if (segments.length === 0) {
			return parent;
		}

		for (let i = 0; i < segments.length; i++) {
			const id = directoryNodeId(adapter.id, segments.slice(0, i + 1));
			let dirItem = parent.children.get(id);
			if (!dirItem) {
				const dirFsPath = directoryNodeFsPath(fileUri.fsPath, segments.length, i);
				dirItem = this.controller.createTestItem(id, segments[i], vscode.Uri.file(dirFsPath));
				dirItem.tags = [frameworkTag(adapter.id)];
				dirItem.sortText = directorySortKey(segments.slice(0, i + 1));
				parent.children.add(dirItem);
			}
			parent = dirItem;
		}
		return parent;
	}

	private ensureRoot(adapter: TestFrameworkAdapter): vscode.TestItem {
		const id = frameworkRootId(adapter.id);
		let root = this.controller.items.get(id);
		if (!root) {
			root = this.controller.createTestItem(id, adapter.label);
			root.tags = [frameworkTag(adapter.id)];
			root.description = this.launchDescription(adapter);
			this.controller.items.add(root);
		}
		return root;
	}

	private readonly runHandler = async (
		request: vscode.TestRunRequest,
		token: vscode.CancellationToken
	): Promise<void> => {
		const root = this.treeRoot;
		if (!root) {
			return;
		}
		if (!ensureWorkspaceTrusted('прогон тестов')) {
			return;
		}
		this.activeRuns += 1;
		try {
			await this.resolveForRun(request);

			const units = this.collectRunUnits(request);
			if (units.length === 0) {
				return;
			}

			const run = this.controller.createTestRun(request);

			const launch = await this.launchForRun(root, units);
			for (const { unit, problem } of launch.refused) {
				const suite = this.suiteNode(unit.entry.item);
				this.markAll(run, this.leafItems(unit.entry.item), 'errored', problem, suite ? [suite] : undefined);
			}
			if (launch.units.length === 0) {
				run.end();
				return;
			}
			if (launch.header) {
				run.appendOutput(launch.header);
				log.info(launch.header.trim());
			}

			for (const unit of launch.units) {
				for (const item of this.leafItems(unit.entry.item)) {
					run.enqueued(item);
				}
				const suite = this.suiteNode(unit.entry.item);
				if (suite) {
					run.enqueued(suite);
				}
			}

			await this.queue.enqueue(() =>
				runWithProject(root, async () => {
					try {
						await this.runUnits(run, launch.units, token, root);
					} finally {
						run.end();
					}
				})
			);
		} finally {
			this.activeRuns -= 1;
			this.flushPendingRebuild();
		}
	};

	private async runUnits(
		run: vscode.TestRun,
		units: RequestUnit[],
		token: vscode.CancellationToken,
		root: string
	): Promise<void> {
		const batches = new Map<string, RequestUnit[]>();
		const individual: RequestUnit[] = [];

		for (const unit of units) {
			const uri = unit.entry.item.uri;
			if (!unit.caseNames && unit.entry.adapter.buildBatchRunPlan && uri) {
				const groupKey = unit.entry.adapter.batchGroupKey?.(uri) ?? path.dirname(uri.fsPath);
				const key = `${unit.entry.adapter.id} ${groupKey}`;
				const group = batches.get(key);
				if (group) {
					group.push(unit);
				} else {
					batches.set(key, [unit]);
				}
			} else {
				individual.push(unit);
			}
		}

		for (const group of batches.values()) {
			if (token.isCancellationRequested) {
				return;
			}
			if (group.length < 2 || !(await this.runBatch(run, group, token, root))) {
				individual.push(...group);
			}
		}

		for (const unit of individual) {
			if (token.isCancellationRequested) {
				break;
			}
			await this.runUnit(run, unit, token, root);
		}
	}

	private discoveredFilesOf(adapter: TestFrameworkAdapter): vscode.Uri[] {
		const found: vscode.Uri[] = [];
		for (const entry of this.files.values()) {
			if (entry.adapter.id === adapter.id && entry.item.uri) {
				found.push(entry.item.uri);
			}
		}
		return found;
	}

	private async runBatch(
		run: vscode.TestRun,
		units: RequestUnit[],
		token: vscode.CancellationToken,
		root: string
	): Promise<boolean> {
		const adapter = units[0].entry.adapter;
		const entries = units.map((unit) => unit.entry);
		const allLeaves = entries.flatMap((entry) => this.leafItems(entry.item));
		const allSuites = entries
			.map((entry) => this.suiteNode(entry.item))
			.filter((suite): suite is vscode.TestItem => suite !== undefined);

		const runUnits: RunUnit[] = [];
		for (const unit of units) {
			if (!unit.entry.item.uri) {
				this.markAll(run, allLeaves, 'errored', 'У элемента теста нет привязанного файла', allSuites);
				return true;
			}
			runUnits.push({ fileUri: unit.entry.item.uri, ...(unit.tags ? { tags: unit.tags } : {}) });
		}

		let reportDir = '';
		if (adapter.usesReportDir !== false) {
			const created = await this.createReportDir(adapter.id, root);
			if (!created) {
				this.markAll(run, allLeaves, 'errored', 'Не удалось создать каталог отчёта прогона', allSuites);
				return true;
			}
			reportDir = created;
		}

		let plan: AdapterRunPlan | undefined;
		let result: CancellableProcessResult;
		let lockHandle: ExclusiveLockHandle | undefined;
		try {
			const discovered = this.discoveredFilesOf(adapter);
			plan = await adapter.buildBatchRunPlan!(runUnits, reportDir, discovered);
			if (!plan) {
				await this.cleanupReportDir(reportDir);
				return false;
			}

			if (plan.reportTarget) {
				await this.ensureConfiguredReportDir(plan.reportTarget, adapter.id);
				await this.clearReportTarget(plan.reportTarget);
			}
			if (plan.exitCodePath) {
				await fs.rm(plan.exitCodePath, { force: true }).catch(() => undefined);
			}

			const secrets = plan.secretsToMask ?? [];
			const onOutput = (chunk: string) =>
				run.appendOutput(maskSecrets(chunk, secrets).replaceAll(/(?<!\r)\n/g, '\r\n'));
			run.appendOutput(`\r\n=== ${adapter.label}: батч-прогон (${entries.length} файлов) ===\r\n`);

			for (const item of allLeaves) {
				run.started(item);
			}
			for (const suite of allSuites) {
				run.started(suite);
			}

			if (plan.ibLockConnection) {
				lockHandle = await acquireExclusiveLock(resolveIbLockPath(root, plan.ibLockConnection), {
					operation: `test.${adapter.id}`,
					targetLabel: adapter.label,
				});
			}

			for (const step of plan.prepare ?? []) {
				if (token.isCancellationRequested) {
					await this.cleanupReportDir(reportDir);
					return true;
				}
				run.appendOutput(`\r\n--- ${step.title} ---\r\n`);
				const stepResult = step.tool === 'action'
					? await runActionStep(step)
					: await this.executeStep(step.tool, step.args, plan.env, token, onOutput, root);
				if (stepResult.cancelled) {
					await this.cleanupReportDir(reportDir);
					return true;
				}
				if (!stepResult.success) {
					const tail = maskSecrets(`${stepResult.stdout}\n${stepResult.stderr}`, secrets).slice(-ERROR_OUTPUT_TAIL_LENGTH);
					this.markAll(
						run,
						allLeaves,
						'errored',
						`Шаг «${step.title}» завершился с кодом ${stepResult.exitCode}.\n${tail}`,
						allSuites
					);
					await this.cleanupReportDir(reportDir);
					return true;
				}
			}

			result = await this.executeStep(plan.tool, plan.args, plan.env, token, onOutput, root, plan.program, plan.timeoutMs);
		} catch (error) {
			this.markAll(run, allLeaves, 'errored', `Ошибка запуска: ${(error as Error).message}`, allSuites);
			await this.cleanupReportDir(reportDir);
			return true;
		} finally {
			await lockHandle?.release().catch(() => undefined);
		}

		if (result.cancelled) {
			await this.cleanupReportDir(reportDir);
			return true;
		}

		const target: ReportTarget = plan.reportTarget ?? { format: 'junit', path: reportDir };
		let junitCases = await this.readReports(target);
		if (junitCases && adapter.transformReportCases) {
			junitCases = adapter.transformReportCases(junitCases);
		}

		if (junitCases === undefined || junitCases.length === 0) {
			const exitCodeFromFile = plan.exitCodePath ? await readYaxunitExitCode(plan.exitCodePath) : undefined;
			const displayCode = exitCodeFromFile ?? result.exitCode;
			const tail = await this.buildMissingReportTail(result, plan.diagnosticLogPaths, plan.secretsToMask);
			const planHint = plan.noReportHint ? `\n${plan.noReportHint}` : '';
			this.markAll(
				run,
				allLeaves,
				'errored',
				`Прогон завершился без отчёта (код возврата ${displayCode}).` +
					`${planHint}${missingRunnerHint(result)}${missingDependencyHint(result)}\n${tail}`,
				allSuites
			);
			return true;
		}

		const routable: RoutableFile[] = entries.map((entry) => ({
			id: entry.item.id,
			fsPath: entry.item.uri!.fsPath,
			label: this.fileLabels.get(entry.item.id),
		}));
		const { byFile, unrouted } = routeReportCases(junitCases, routable);

		for (const entry of entries) {
			this.applyResults(run, entry, byFile.get(entry.item.id) ?? unrouted, true);
		}

		if (byFile.size > 0) {
			for (const orphan of unrouted) {
				run.appendOutput(
					`\r\n[предупреждение] testcase «${orphan.name}» (${orphan.status}) не сопоставлен ни с одним файлом\r\n`
				);
			}
		}

		await this.cleanupReportDir(reportDir);
		return true;
	}

	private async resolveForRun(request: vscode.TestRunRequest): Promise<void> {
		const seen = new Set<string>();
		const targets: FileEntry[] = [];

		const visit = (item: vscode.TestItem) => {
			const entry = this.files.get(item.id);
			if (entry) {
				if (!seen.has(entry.item.id)) {
					seen.add(entry.item.id);
					targets.push(entry);
				}
				return;
			}
			if (item.parent && this.files.has(item.parent.id)) {
				return;
			}
			item.children.forEach((child) => visit(child));
		};

		const included = request.include ?? [...this.controller.items].map(([, item]) => item);
		for (const item of included) {
			visit(item);
		}

		await Promise.all(targets.map((entry) => this.resolveFile(entry)));
	}

	private flushPendingRebuild(): void {
		if (this.activeRuns > 0 || !this.rebuildPending) {
			return;
		}
		this.rebuildPending = false;
		this.scheduleRebuild();
	}

	private collectRunUnits(request: vscode.TestRunRequest): RequestUnit[] {
		const excluded = new Set(request.exclude?.map((item) => item.id) ?? []);
		const byFile = new Map<string, RequestUnit>();

		const addFile = (entry: FileEntry, caseNames?: string[]) => {
			if (excluded.has(entry.item.id)) {
				return;
			}
			const existing = byFile.get(entry.item.id);
			if (!existing) {
				byFile.set(entry.item.id, { entry, caseNames });
				return;
			}
			if (existing.caseNames && caseNames) {
				existing.caseNames = [...new Set([...existing.caseNames, ...caseNames])];
			} else {
				existing.caseNames = undefined;
			}
		};

		const visit = (item: vscode.TestItem) => {
			if (excluded.has(item.id)) {
				return;
			}

			const fileEntry = this.files.get(item.id);
			if (fileEntry) {
				addFile(fileEntry);
				return;
			}

			if (item.parent) {
				const parentEntry = this.files.get(item.parent.id);
				if (parentEntry) {
					addFile(parentEntry, [this.caseMethodNames.get(item.id) ?? item.label]);
					return;
				}
			}

			item.children.forEach((child) => visit(child));
		};

		const included = request.include ?? [...this.controller.items].map(([, item]) => item);
		for (const item of included) {
			visit(item);
		}

		return [...byFile.values()];
	}

	private async runUnit(
		run: vscode.TestRun,
		unit: RequestUnit,
		token: vscode.CancellationToken,
		root: string
	): Promise<void> {
		const { entry, caseNames, tags } = unit;
		const adapter = entry.adapter;
		const leaves = this.leafItems(entry.item);
		const suite = this.suiteNode(entry.item);

		for (const item of leaves) {
			run.started(item);
		}
		if (suite) {
			run.started(suite);
		}

		const fileUri = entry.item.uri;
		if (!fileUri) {
			this.markAll(run, leaves, 'errored', 'У элемента теста нет привязанного файла', suite ? [suite] : undefined);
			return;
		}

		let reportDir = '';
		if (adapter.usesReportDir !== false) {
			const created = await this.createReportDir(adapter.id, root);
			if (!created) {
				this.markAll(run, leaves, 'errored', 'Не удалось создать каталог отчёта прогона', suite ? [suite] : undefined);
				return;
			}
			reportDir = created;
		}

		let result: CancellableProcessResult;
		let plan: AdapterRunPlan;
		let lockHandle: ExclusiveLockHandle | undefined;
		try {
			const runUnit: RunUnit = { fileUri, caseNames, ...(tags ? { tags } : {}) };
			plan = await adapter.buildRunPlan(runUnit, reportDir);

			if (plan.reportTarget) {
				await this.ensureConfiguredReportDir(plan.reportTarget, adapter.id);
				await this.clearReportTarget(plan.reportTarget);
			}
			if (plan.exitCodePath) {
				await fs.rm(plan.exitCodePath, { force: true }).catch(() => undefined);
			}

			const secrets = plan.secretsToMask ?? [];
			const onOutput = (chunk: string) =>
				run.appendOutput(maskSecrets(chunk, secrets).replaceAll(/(?<!\r)\n/g, '\r\n'), undefined, entry.item);

			run.appendOutput(`\r\n=== ${adapter.label}: ${entry.item.label} ===\r\n`, undefined, entry.item);

			if (plan.ibLockConnection) {
				lockHandle = await acquireExclusiveLock(resolveIbLockPath(root, plan.ibLockConnection), {
					operation: `test.${adapter.id}`,
					targetLabel: adapter.label,
				});
			}

			for (const step of plan.prepare ?? []) {
				if (token.isCancellationRequested) {
					await this.cleanupReportDir(reportDir);
					return;
				}
				run.appendOutput(`\r\n--- ${step.title} ---\r\n`, undefined, entry.item);
				const stepResult = step.tool === 'action'
					? await runActionStep(step)
					: await this.executeStep(step.tool, step.args, plan.env, token, onOutput, root);
				if (stepResult.cancelled) {
					await this.cleanupReportDir(reportDir);
					return;
				}
				if (!stepResult.success) {
					const tail = maskSecrets(`${stepResult.stdout}\n${stepResult.stderr}`, secrets).slice(-ERROR_OUTPUT_TAIL_LENGTH);
					this.markAll(
						run,
						leaves,
						'errored',
						`Шаг «${step.title}» завершился с кодом ${stepResult.exitCode}.\n${tail}`,
						suite ? [suite] : undefined
					);
					await this.cleanupReportDir(reportDir);
					return;
				}
			}

			result = await this.executeStep(plan.tool, plan.args, plan.env, token, onOutput, root, plan.program, plan.timeoutMs);
		} catch (error) {
			this.markAll(run, leaves, 'errored', `Ошибка запуска: ${(error as Error).message}`, suite ? [suite] : undefined);
			await this.cleanupReportDir(reportDir);
			return;
		} finally {
			await lockHandle?.release().catch(() => undefined);
		}

		if (result.cancelled) {
			await this.cleanupReportDir(reportDir);
			return;
		}

		const target: ReportTarget = plan.reportTarget ?? { format: 'junit', path: reportDir };
		let junitCases = await this.readReports(target);
		if (junitCases && adapter.transformReportCases) {
			junitCases = adapter.transformReportCases(junitCases);
		}

		if (junitCases === undefined || junitCases.length === 0) {
			const exitCodeFromFile = plan.exitCodePath ? await readYaxunitExitCode(plan.exitCodePath) : undefined;
			const displayCode = exitCodeFromFile ?? result.exitCode;
			const tail = await this.buildMissingReportTail(result, plan.diagnosticLogPaths, plan.secretsToMask);
			const planHint = plan.noReportHint ? `\n${plan.noReportHint}` : '';
			this.markAll(
				run,
				leaves,
				'errored',
				`Прогон завершился без jUnit-отчёта (код возврата ${displayCode}).` +
					`${planHint}${missingRunnerHint(result)}${missingDependencyHint(result)}\n${tail}`,
				suite ? [suite] : undefined
			);
			return;
		}

		this.applyResults(run, entry, junitCases);
		await this.cleanupReportDir(reportDir);
	}

	private async buildMissingReportTail(
		result: CancellableProcessResult,
		diagnosticLogPaths?: readonly string[],
		secretsToMask: readonly string[] = []
	): Promise<string> {
		const redact = (text: string): string =>
			maskSecrets(text, secretsToMask)
				.replace(/(\/(?:P|AP)(?:\s+)?)(?:"[^"]*"|'[^']*'|\S+)/gi, '$1***')
				.replace(/((?:Pwd|Password)\s*=\s*)(?:"[^"]*"|'[^']*'|[^;\s]+)/gi, '$1***');

		const parts: string[] = [];
		const stdioText = redact(`${result.stdout}\n${result.stderr}`).trim();
		if (stdioText) {
			parts.push(stdioText);
		}
		for (const logPath of diagnosticLogPaths ?? []) {
			if (!logPath) {
				continue;
			}
			try {
				const raw = await fs.readFile(logPath);
				const decoded = redact(decodeProcessOutput(raw)).trim();
				if (decoded) {
					parts.push(`[${path.basename(logPath)}]\n${decoded}`);
				}
			} catch {
				// Игнорируем недоступный лог
			}
		}
		return parts.join('\n').slice(-ERROR_OUTPUT_TAIL_LENGTH);
	}

	private async executeStep(
		tool: 'shell' | 'direct',
		args: string[],
		env: NodeJS.ProcessEnv | undefined,
		token: vscode.CancellationToken,
		onOutput: (chunk: string) => void,
		root: string,
		program?: ProgramCall,
		timeoutMs?: number
	): Promise<CancellableProcessResult> {
		if (tool === 'direct') {
			if (!program) {
				throw new Error('В плане прямого запуска (direct) отсутствует описание программы.');
			}
			if (!timeoutMs || timeoutMs <= 0) {
				return runCancellableCommand(program, { cwd: root, env, token, onOutput });
			}
			const linked = new vscode.CancellationTokenSource();
			let timedOut = false;
			const parentSub = token.onCancellationRequested(() => linked.cancel());
			const timer = setTimeout(() => {
				timedOut = true;
				linked.cancel();
			}, timeoutMs);
			try {
				const res = await runCancellableCommand(program, {
					cwd: root,
					env,
					token: linked.token,
					onOutput,
				});
				if (timedOut && !token.isCancellationRequested) {
					const timeoutMsg = `Превышен таймаут выполнения тестов (${Math.round(timeoutMs / 1000)} с).`;
					return {
						...res,
						success: false,
						cancelled: false,
						stderr: [res.stderr, timeoutMsg].filter(Boolean).join('\n'),
					};
				}
				return res;
			} finally {
				clearTimeout(timer);
				parentSub.dispose();
				linked.dispose();
			}
		}
		const processEnv = await runWithProject(root, () => this.runtime.launchEnv(env));
		return runCancellableCommand(args[0], {
			cwd: root,
			env: processEnv,
			token,
			onOutput,
		});
	}

	private applyResults(
		run: vscode.TestRun,
		entry: FileEntry,
		junitCases: JUnitCase[],
		quietUnmatched = false
	): void {
		const leaves = this.leafItems(entry.item);
		const known: KnownCase[] = leaves.map((item) => ({
			id: item.id,
			caseName: item.label,
			suiteName: this.caseGroupNames.get(item.id),
		}));
		const { results, unmatched } = mapResults(junitCases, known);

		for (const item of leaves) {
			const mapped = results.get(item.id);
			if (!mapped) {
				run.skipped(item);
				continue;
			}

			switch (mapped.status) {
				case 'passed':
					run.passed(item, mapped.durationMs);
					break;
				case 'skipped':
					run.skipped(item);
					break;
				case 'failed':
				case 'error': {
					const messages = mapped.messages.map((failure) => {
						const message =
							failure.expected !== undefined && failure.actual !== undefined
								? vscode.TestMessage.diff(failure.text, failure.expected, failure.actual)
								: new vscode.TestMessage(failure.text);
						if (item.uri && item.range) {
							message.location = new vscode.Location(item.uri, item.range.start);
						}
						return message;
					});
					if (mapped.status === 'failed') {
						run.failed(item, messages, mapped.durationMs);
					} else {
						run.errored(item, messages, mapped.durationMs);
					}
					break;
				}
			}
		}

		this.markSuiteAggregate(run, entry.item, results);

		if (quietUnmatched) {
			for (const orphan of unmatched) {
				log.debug(`батч: testcase «${orphan.name}» (${orphan.status}) не сопоставлен с ${entry.item.id}`);
			}
			return;
		}

		for (const orphan of unmatched) {
			run.appendOutput(
				`\r\n[предупреждение] testcase «${orphan.name}» (${orphan.status}) не сопоставлен с деревом тестов\r\n`,
				undefined,
				entry.item
			);
		}
	}

	private markSuiteAggregate(
		run: vscode.TestRun,
		fileItem: vscode.TestItem,
		results: Map<string, MappedResult>
	): void {
		const suite = this.suiteNode(fileItem);
		if (!suite) {
			return;
		}

		let anyError = false;
		let anyFailed = false;
		let anyPassed = false;
		let duration: number | undefined;
		for (const mapped of results.values()) {
			if (mapped.status === 'error') {
				anyError = true;
			} else if (mapped.status === 'failed') {
				anyFailed = true;
			} else if (mapped.status === 'passed') {
				anyPassed = true;
			}
			if (mapped.durationMs !== undefined) {
				duration = (duration ?? 0) + mapped.durationMs;
			}
		}

		if (anyError) {
			run.errored(suite, [], duration);
		} else if (anyFailed) {
			run.failed(suite, [], duration);
		} else if (anyPassed) {
			run.passed(suite, duration);
		} else {
			run.skipped(suite);
		}
	}

	private leafItems(fileItem: vscode.TestItem): vscode.TestItem[] {
		const leaves: vscode.TestItem[] = [];
		fileItem.children.forEach((child) => leaves.push(child));
		return leaves.length > 0 ? leaves : [fileItem];
	}

	private markAll(
		run: vscode.TestRun,
		items: vscode.TestItem[],
		_status: 'errored',
		message: string,
		suites?: vscode.TestItem[]
	): void {
		log.warn(message);
		for (const item of items) {
			run.errored(item, new vscode.TestMessage(message));
		}
		for (const suite of suites ?? []) {
			run.errored(suite, new vscode.TestMessage(message));
		}
	}

	private suiteNode(fileItem: vscode.TestItem): vscode.TestItem | undefined {
		return fileItem.children.size > 0 ? fileItem : undefined;
	}

	private reportsBaseDir(root: string): string {
		const out = projectConfiguration(root).get<string>('path.out', DEFAULT_PATHS.out);
		return path.join(root, out, BUILD_SUBDIRS.testapi);
	}

	public async cleanupAllReports(): Promise<void> {
		if (!this.projectRoot) {
			return;
		}
		const baseDir = this.reportsBaseDir(this.projectRoot);
		try {
			await fs.rm(baseDir, { recursive: true, force: true });
		} catch (error) {
			log.debug(`Очистка каталога отчётов ${baseDir} не удалась: ${(error as Error).message}`);
		}
	}

	private async createReportDir(adapterId: string, root: string): Promise<string | undefined> {
		const baseDir = this.reportsBaseDir(root);
		this.runCounter += 1;
		const dir = path.join(baseDir, `${adapterId}-${Date.now()}-${this.runCounter}`);
		try {
			await fs.mkdir(dir, { recursive: true });
			return dir;
		} catch (error) {
			log.error(`Не удалось создать каталог отчёта ${dir}: ${(error as Error).message}`);
			return undefined;
		}
	}

	private async readReports(target: ReportTarget): Promise<JUnitCase[] | undefined> {
		const extension = target.format === 'cucumber' ? '.json' : '.xml';
		const files: string[] = [];

		try {
			const stat = await fs.stat(target.path);
			if (stat.isDirectory()) {
				const names = await fs.readdir(target.path);
				for (const name of names) {
					if (name.toLowerCase().endsWith(extension)) {
						files.push(path.join(target.path, name));
					}
				}
			} else {
				files.push(target.path);
			}
		} catch {
			return undefined;
		}

		if (files.length === 0) {
			return undefined;
		}

		const cases: JUnitCase[] = [];
		for (const file of files) {
			try {
				const content = await fs.readFile(file, 'utf8');
				cases.push(
					...(target.format === 'cucumber' ? parseCucumberJson(content) : parseJUnitXml(content))
				);
			} catch (error) {
				log.warn(`Не удалось разобрать отчёт ${file}: ${(error as Error).message}`);
			}
		}
		return cases;
	}

	private async ensureConfiguredReportDir(target: ReportTarget, framework: string): Promise<void> {
		const dir = framework === 'vanessa' ? target.path : path.dirname(target.path);
		try {
			await fs.mkdir(dir, { recursive: true });
		} catch (error) {
			log.warn(`Каталог отчёта ${dir} не создан: ${(error as Error).message}`);
		}
	}

	private async clearReportTarget(target: ReportTarget): Promise<void> {
		const extension = target.format === 'cucumber' ? '.json' : '.xml';
		try {
			const stat = await fs.stat(target.path);
			if (stat.isDirectory()) {
				const names = await fs.readdir(target.path);
				await Promise.all(
					names
						.filter((name) => name.toLowerCase().endsWith(extension))
						.map((name) => fs.rm(path.join(target.path, name), { force: true }))
				);
			} else {
				await fs.rm(target.path, { force: true });
			}
		} catch {
			// Цели ещё нет — нечего чистить
		}
	}

	private async cleanupReportDir(reportDir: string): Promise<void> {
		if (!reportDir) {
			return;
		}
		try {
			await fs.rm(reportDir, { recursive: true, force: true });
		} catch {
			// Не критично: каталог почистится при следующей активации
		}
	}

	private disposeWatchers(): void {
		for (const watcher of this.watchers) {
			watcher.dispose();
		}
		this.watchers = [];
	}

	public dispose(): void {
		if (this.rebuildTimer) {
			clearTimeout(this.rebuildTimer);
			this.rebuildTimer = undefined;
		}
		this.disposeWatchers();
		for (const disposable of this.disposables) {
			disposable.dispose();
		}
	}
}

// ---------------------------------------------------------------------------
// Feature registration & Configure command
// ---------------------------------------------------------------------------

/** Результат регистрации фичи тестирования. */
export interface TestingFeature {
	disposables: vscode.Disposable[];
	rebuild: () => void;
}

/** Дерево тестов в панели тестирования VS Code. */
export interface TestExplorer extends TestingFeature {
	controller: TestingController;
}

interface FrameworkPick extends vscode.QuickPickItem {
	key: 'vanessa' | 'yaxunit';
	defaultEnabled: boolean;
	dir?: string;
}

interface ConfigureTestingOptions {
	wait?: boolean;
	frameworks?: string[];
}

function configureResult(success: boolean, message: string): StructuredCommandResult {
	return {
		success,
		exitCode: success ? 0 : 1,
		stdout: success ? message : '',
		stderr: success ? '' : message,
	};
}

function normalizeRelative(dir: string): string {
	return dir.replace(/^\.[\\/]/, '');
}

async function pathExists(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
	}
}

/**
 * Регистрирует команду «Настроить тесты» (`1c-agy-tools.test.configure`).
 */
export function registerConfigureTestingCommand(runtime: ProjectRuntimeContext): vscode.Disposable {
	return vscode.commands.registerCommand('1c-agy-tools.test.configure', async (arg?: unknown) => {
		const opts: ConfigureTestingOptions | undefined =
			typeof arg === 'object' && arg !== null ? (arg as ConfigureTestingOptions) : undefined;
		const wait = opts?.wait === true;

		const workspaceRoot = runtime.getWorkspaceRoot();
		const config = projectConfiguration(workspaceRoot);
		const target = workspaceRoot
			? configurationWriteTarget(workspaceRoot)
			: vscode.ConfigurationTarget.Workspace;
		const featuresPath = config.get<string>('test.path.features', DEFAULT_TESTING.featuresPath);
		const paths = workspaceRoot ? await projectPaths(workspaceRoot) : undefined;
		const testsCfe = paths?.testExtensionsContainer ?? CONVENTIONAL_PATHS.testsCfe;

		const frameworks: FrameworkPick[] = [
			{
				key: 'vanessa',
				label: 'Vanessa Automation',
				description: `сценарии .feature в ${featuresPath} (нужны исходники конфигурации)`,
				defaultEnabled: true,
				dir: featuresPath,
			},
			{
				key: 'yaxunit',
				label: 'YAxUnit',
				description: `модули тестового расширения (исходный код в ${testsCfe})`,
				defaultEnabled: true,
				dir: testsCfe,
			},
		];

		let selectedKeys: Set<string>;
		const nonInteractive = Array.isArray(opts?.frameworks);
		if (opts !== undefined && !nonInteractive) {
			const message =
				'Настройка тестов без параметра frameworks требует выбора в UI; ' +
				'передайте frameworks (vanessa, yaxunit)';
			if (wait) {
				return configureResult(false, message);
			}
			void vscode.window.showErrorMessage(message);
			return;
		}
		if (nonInteractive) {
			const knownKeys = new Set<string>(frameworks.map((framework) => framework.key));
			const requested = (opts?.frameworks ?? []).map((key) => String(key).trim().toLowerCase());
			const invalid = requested.filter((key) => !knownKeys.has(key));
			if (invalid.length > 0) {
				const message = `Неизвестные фреймворки: ${invalid.join(', ')}. Доступные: ${[...knownKeys].join(', ')}.`;
				if (wait) {
					return configureResult(false, message);
				}
				void vscode.window.showErrorMessage(message);
				return;
			}
			selectedKeys = new Set(requested);
		} else {
			const picks = frameworks.map((framework) => ({
				...framework,
				picked: config.get<boolean>(`test.frameworks.${framework.key}`, framework.defaultEnabled),
			}));

			const selected = await vscode.window.showQuickPick(picks, {
				canPickMany: true,
				title: 'Тестовые фреймворки проекта',
				placeHolder: 'Отметьте фреймворки, которые показывать в панели тестирования',
			});
			if (!selected) {
				return;
			}
			selectedKeys = new Set(selected.map((item) => item.key));
		}

		for (const framework of frameworks) {
			await config.update(`test.frameworks.${framework.key}`, selectedKeys.has(framework.key), target);
		}
		if (!config.get<boolean>('test.panelEnabled', true)) {
			await config.update('test.panelEnabled', true, target);
		}

		const createdDirs: string[] = [];
		if (workspaceRoot) {
			const candidateDirs = frameworks
				.filter((framework) => framework.dir && selectedKeys.has(framework.key))
				.map((framework) => framework.dir as string);
			const existsResults = await Promise.all(
				candidateDirs.map((dir) => pathExists(path.join(workspaceRoot, normalizeRelative(dir))))
			);
			const missing = candidateDirs.filter((_dir, index) => !existsResults[index]);

			if (missing.length > 0) {
				let shouldCreate = nonInteractive;
				if (!nonInteractive) {
					const action = await vscode.window.showInformationMessage(
						`Настройки тестирования обновлены. Создать недостающие каталоги: ${missing.join(', ')}?`,
						'Создать',
						'Не сейчас'
					);
					shouldCreate = action === 'Создать';
				}
				if (shouldCreate) {
					for (const dir of missing) {
						try {
							await fs.mkdir(path.join(workspaceRoot, normalizeRelative(dir)), { recursive: true });
							createdDirs.push(dir);
						} catch (error) {
							log.warn(`Не удалось создать каталог ${dir}: ${(error as Error).message}`);
						}
					}
				}
				if (!nonInteractive) {
					return;
				}
			}
		}

		const enabledList = [...selectedKeys].join(', ') || 'нет';
		const summary =
			createdDirs.length > 0
				? `Настройки тестирования обновлены. Включены: ${enabledList}. Созданы каталоги: ${createdDirs.join(', ')}.`
				: `Настройки тестирования обновлены. Включены: ${enabledList}.`;
		if (wait) {
			return configureResult(true, summary);
		}
		notifyQuiet(
			createdDirs.length > 0
				? `Настройки тестирования обновлены, созданы каталоги: ${createdDirs.join(', ')}`
				: 'Настройки тестирования обновлены'
		);
	});
}

/**
 * Регистрирует интеграцию тестов 1С с панелью тестирования VS Code.
 */
export function registerTestingFeature(params: {
	isProjectRef: { current: boolean };
	context?: vscode.ExtensionContext;
}): TestingFeature {
	const runtime = ProjectRuntimeContext.getInstance(params.context);
	const configureCommand = registerConfigureTestingCommand(runtime);
	const explorer = registerTestExplorer({
		isProjectRef: params.isProjectRef,
		adapters: [
			new VanessaAdapter(runtime, params.context),
			new YaxunitAdapter(runtime),
		],
		runtime,
	});
	return {
		disposables: [
			...explorer.disposables,
			configureCommand,
		],
		rebuild: explorer.rebuild,
	};
}

/**
 * Создаёт TestController текущего проекта и пересобирает дерево при смене проекта,
 * его раскладки и настроек группы test.
 */
export function registerTestExplorer(params: {
	isProjectRef: { current: boolean };
	adapters: TestFrameworkAdapter[];
	runtime: ProjectRuntimeContext;
	controllerOptions?: TestingControllerOptions;
}): TestExplorer {
	const controller = new TestingController(
		params.adapters,
		params.runtime,
		params.isProjectRef,
		params.controllerOptions
	);

	void controller.cleanupAllReports().then(() => controller.scheduleRebuild());

	const onConfigChange = vscode.workspace.onDidChangeConfiguration((event) => {
		const root = controller.root;
		if (event.affectsConfiguration('1c-agy-tools.test', root ? vscode.Uri.file(root) : undefined)) {
			controller.scheduleRebuild();
		}
	});
	const onLayoutChange = onDidChangeProjectLayout(() => controller.scheduleRebuild());
	const onProjectsChange = onDidChangeProjects(() => controller.scheduleRebuild());
	const onCurrentProjectChange = onDidChangeCurrentProject((change) => controller.setProject(change.current));

	const onRename = vscode.workspace.onDidRenameFiles((event) => {
		for (const file of event.files) {
			invalidateScannerCaches(file.oldUri.fsPath);
			invalidateScannerCaches(file.newUri.fsPath);
		}
		controller.scheduleRebuild();
	});
	const onDelete = vscode.workspace.onDidDeleteFiles((event) => {
		for (const uri of event.files) {
			invalidateScannerCaches(uri.fsPath);
		}
		controller.scheduleRebuild();
	});

	return {
		controller,
		disposables: [
			controller,
			onConfigChange,
			onLayoutChange,
			onProjectsChange,
			onCurrentProjectChange,
			onRename,
			onDelete,
		],
		rebuild: () => controller.scheduleRebuild(),
	};
}
