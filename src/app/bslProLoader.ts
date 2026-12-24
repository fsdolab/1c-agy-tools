import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { WorkspaceMetadataIndexHost } from '../features/metadata/workspaceMetadataIndexHost';
import { logger } from '../shared/runtime/structuredLogger';
import type { CompactCatalogSnapshot, ObjectStructureSummary } from '../shared/metadataIndexContract';
import {
	BSL_PRO_MODULE_ID,
	BSL_PRO_RECOMMENDED_VERSION,
	type BslProModuleSource,
	isProPackOutdated,
	loadExternalCjsModule,
	resolveBslProModuleLocation,
	resolveSharedProModuleDir,
	verifyProPackDirectory,
} from '../shared/proPackCore';
import { resolveProjectLayout, type ProjectLayout } from '../shared/workspace/layoutScanner';
import { onDidChangeProjectLayout } from '../shared/workspace/projectContextAdapter';
import { resolveSharedStorageRoot } from '../shared/sharedStorageCore';
import { extractZip } from '../shared/runtime/componentDownloaderCore';
import {
	currentRoot,
	onDidChangeCurrentProject,
	onDidChangeProjects,
	projectsSnapshot,
} from '../shared/workspace/activeProjectState';

export interface BslProLogger {
	info(msg: string): void;
	warn(msg: string): void;
	error(msg: string): void;
	debug(msg: string): void;
}

export interface BslProHostContext {
	readonly extensionPath: string;
	readonly storageRoot: string;
	readonly isTestMode: boolean;
	readonly log: BslProLogger;
	readonly proPackVersion?: string;
	readonly proPackSource?: BslProModuleSource;
	readonly extensionVersion?: string;
	readonly recommendedProPackVersion?: string;
	getProjectRoots(): string[];
	getCurrentProjectRoot(): string | undefined;
	getProjectLayout(root: string): Promise<ProjectLayout>;
	readonly onDidChangeProjects: vscode.Event<void>;
	readonly onDidChangeCurrentProject: vscode.Event<string | undefined>;
	readonly onDidChangeProjectLayout: vscode.Event<{ projects: boolean }>;
	waitForMetadataReady?(): Promise<void>;
	getMetadataCatalogSnapshot?(root: string): Promise<CompactCatalogSnapshot | undefined>;
	getMetadataObjectStructure?(
		root: string,
		sourceId: string,
		kind: string,
		name: string,
		mdoAbsPath?: string
	): Promise<ObjectStructureSummary | undefined>;
}

export interface TryLoadBslProEngineOptions {
	readonly waitForMetadataReady?: () => Promise<void>;
}

export interface BslProEngineRegistration {
	readonly disposables: vscode.Disposable[];
	reindexProject?(): Promise<void>;
	generateBslLsConfig?(): Promise<void>;
	runBslLsDiffAnalysis?(): Promise<void>;
}

export interface BslProModuleApi {
	registerBslProEngine(
		context: vscode.ExtensionContext,
		host: BslProHostContext
	): Promise<BslProEngineRegistration> | BslProEngineRegistration;
}

const BSL_PRO_AVAILABLE_CONTEXT = '1c-agy-tools.bsl.proAvailable';
const METADATA_READY_TIMEOUT_MS = 5000;
const INACTIVE_MESSAGE =
	'Движок 1С: BSL Pro недоступен в текущей сборке или отключён настройкой 1c-agy-tools.bsl.engineMode.';

async function waitWithSafetyTimeout(
	waitFn: (() => Promise<void>) | undefined,
	log: BslProLogger
): Promise<void> {
	if (!waitFn) {
		return;
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const readyPromise = Promise.resolve()
			.then(() => waitFn())
			.catch((error) => {
				log.debug(
					`ожидание готовности метаданных завершилось с ошибкой: ${
						error instanceof Error ? error.message : String(error)
					}`
				);
			});
		const timeoutPromise = new Promise<void>((resolve) => {
			timer = setTimeout(() => {
				timer = undefined;
				resolve();
			}, METADATA_READY_TIMEOUT_MS);
		});
		await Promise.race([readyPromise, timeoutPromise]);
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
			timer = undefined;
		}
	}
}

function collectProjectRoots(): string[] {
	const projects = projectsSnapshot().projects;
	if (projects.length > 0) {
		return projects.map((project) => project.root);
	}
	const fallback = currentRoot();
	return fallback ? [fallback] : [];
}

function isEngineDisabled(): boolean {
	return vscode.workspace.getConfiguration('1c-agy-tools').get<string>('bsl.engineMode', 'native') === 'off';
}

function getGlobalProModulePathSetting(): string | undefined {
	return vscode.workspace
		.getConfiguration('1c-agy-tools')
		.inspect<string>('bsl.path.proModule')?.globalValue;
}

async function promptReloadWindow(message: string): Promise<void> {
	const reloadAction = 'Перезагрузить окно';
	const choice = await vscode.window.showInformationMessage(message, reloadAction);
	if (choice === reloadAction) {
		await vscode.commands.executeCommand('workbench.action.reloadWindow');
	}
}

async function installProPackCommand(log: BslProLogger): Promise<void> {
	const picked = await vscode.window.showOpenDialog({
		title: 'Выберите локальный архив 1C-AGY BSL Pro (.zip)',
		canSelectFiles: true,
		canSelectFolders: false,
		canSelectMany: false,
		filters: {
			'1C-AGY BSL Pro Pack (*.zip)': ['zip'],
		},
	});
	if (!picked || picked.length === 0) {
		return;
	}

	const zipPath = picked[0].fsPath;
	const targetDir = resolveSharedProModuleDir();
	const parentDir = path.dirname(targetDir);
	fs.mkdirSync(parentDir, { recursive: true });
	const stagingDir = path.join(parentDir, `.staging-bsl-${Date.now()}-${process.pid}`);
	const backupDir = path.join(parentDir, `.backup-bsl-${Date.now()}-${process.pid}`);

	try {
		await extractZip(zipPath, stagingDir);
		const verification = verifyProPackDirectory(stagingDir, {
			requireManifest: true,
			expectedModuleId: BSL_PRO_MODULE_ID,
		});
		if (!verification.valid) {
			const msg = `Выбранный архив не прошёл проверку 1C-AGY BSL Pro: ${verification.reason ?? 'неизвестная ошибка'}`;
			log.warn(msg);
			void vscode.window.showErrorMessage(msg);
			return;
		}

		let movedOldToBackup = false;
		if (fs.existsSync(targetDir)) {
			fs.renameSync(targetDir, backupDir);
			movedOldToBackup = true;
		}
		try {
			fs.renameSync(stagingDir, targetDir);
		} catch (moveErr) {
			if (movedOldToBackup && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
				try {
					fs.renameSync(backupDir, targetDir);
				} catch {
					// ignore restore failure
				}
			}
			throw moveErr;
		}
		if (movedOldToBackup && fs.existsSync(backupDir)) {
			fs.rmSync(backupDir, { recursive: true, force: true });
		}

		const verLabel = verification.version ? ` v${verification.version}` : '';
		log.info(`Установлен внешний пакет 1C-AGY BSL Pro${verLabel} в ${targetDir}`);
		await promptReloadWindow(
			`Пакет 1С: BSL Pro${verLabel} успешно подключён. Перезагрузите окно, чтобы активировать движок.`
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		log.error(`Ошибка установки Pro-пакета BSL: ${message}`);
		void vscode.window.showErrorMessage(`Не удалось подключить пакет 1С: BSL Pro: ${message}`);
	} finally {
		if (fs.existsSync(stagingDir)) {
			try {
				fs.rmSync(stagingDir, { recursive: true, force: true });
			} catch {
				// ignore cleanup failure
			}
		}
	}
}

async function removeProPackCommand(log: BslProLogger): Promise<void> {
	const targetDir = resolveSharedProModuleDir();
	const hasShared = fs.existsSync(targetDir);
	const globalSetting = getGlobalProModulePathSetting()?.trim();
	if (!hasShared && !globalSetting) {
		void vscode.window.showInformationMessage('Внешний пакет 1С: BSL Pro не подключён.');
		return;
	}

	const confirmAction = 'Отключить и удалить';
	const choice = await vscode.window.showWarningMessage(
		'Отключить и удалить локальный пакет 1С: BSL Pro? Базовая подсветка синтаксиса 1С и сниппеты останутся активными.',
		{ modal: true },
		confirmAction
	);
	if (choice !== confirmAction) {
		return;
	}

	try {
		if (hasShared) {
			fs.rmSync(targetDir, { recursive: true, force: true });
		}
		if (globalSetting) {
			await vscode.workspace
				.getConfiguration('1c-agy-tools')
				.update('bsl.path.proModule', undefined, vscode.ConfigurationTarget.Global);
		}
		log.info('Внешний пакет 1C-AGY BSL Pro отключён и удалён.');
		await promptReloadWindow(
			'Пакет 1С: BSL Pro отключён. Перезагрузите окно для применения изменений.'
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		log.error(`Ошибка удаления Pro-пакета BSL: ${message}`);
		void vscode.window.showErrorMessage(`Не удалось удалить пакет 1С: BSL Pro: ${message}`);
	}
}

export async function tryLoadBslProEngine(
	context: vscode.ExtensionContext,
	options?: TryLoadBslProEngineOptions
): Promise<vscode.Disposable[]> {
	const log = logger.scope('bsl-pro');
	const isTestMode = context.extensionMode === vscode.ExtensionMode.Test;
	const storageRoot = isTestMode
		? context.globalStorageUri?.fsPath ?? resolveSharedStorageRoot()
		: resolveSharedStorageRoot();

	const currentProjectEmitter = new vscode.EventEmitter<string | undefined>();
	const currentProjectSub = onDidChangeCurrentProject((change) => {
		currentProjectEmitter.fire(change.current);
	});

	const globalSettingPath = getGlobalProModulePathSetting();
	const location = resolveBslProModuleLocation({
		globalSettingPath,
		extensionPath: context.extensionPath,
		isTestMode,
	});

	const host: BslProHostContext = {
		extensionPath: location?.rootDir ?? context.extensionPath,
		storageRoot,
		isTestMode,
		log,
		getProjectRoots: collectProjectRoots,
		getCurrentProjectRoot: currentRoot,
		getProjectLayout: resolveProjectLayout,
		onDidChangeProjects,
		onDidChangeCurrentProject: currentProjectEmitter.event,
		onDidChangeProjectLayout,
		waitForMetadataReady: () => waitWithSafetyTimeout(options?.waitForMetadataReady, log),
		getMetadataCatalogSnapshot: async (root: string): Promise<CompactCatalogSnapshot | undefined> => {
			try {
				const idx =
					WorkspaceMetadataIndexHost.tryGet(root) ??
					(await WorkspaceMetadataIndexHost.getOrCreate(context, root));
				return await idx.getCatalogSnapshot();
			} catch (error) {
				log.debug(
					`getMetadataCatalogSnapshot(${root}): ${error instanceof Error ? error.message : String(error)}`
				);
				return undefined;
			}
		},
		getMetadataObjectStructure: async (
			root: string,
			sourceId: string,
			kind: string,
			name: string,
			mdoAbsPath?: string
		): Promise<ObjectStructureSummary | undefined> => {
			try {
				const idx =
					WorkspaceMetadataIndexHost.tryGet(root) ??
					(await WorkspaceMetadataIndexHost.getOrCreate(context, root));
				return await idx.getObjectStructure(sourceId, kind, name, mdoAbsPath);
			} catch (error) {
				log.debug(
					`getMetadataObjectStructure(${root}, ${sourceId}, ${kind}, ${name}): ${
						error instanceof Error ? error.message : String(error)
					}`
				);
				return undefined;
			}
		},
	};

	let registration: BslProEngineRegistration | undefined;
	let proAvailable = false;

	if (location) {
		const verification = verifyProPackDirectory(location.rootDir, {
			requireManifest: location.source === 'shared',
			expectedModuleId: BSL_PRO_MODULE_ID,
		});
		if (!verification.valid) {
			const reason = verification.reason ?? 'неизвестная ошибка проверки';
			log.warn(`Внешний пакет BSL Pro (${location.source}) не прошёл проверку: ${reason}`);
			if (location.source === 'setting') {
				void vscode.window.showWarningMessage(
					`1С: BSL Pro: недействительный путь в глобальной настройке 1c-agy-tools.bsl.path.proModule (${reason}).`
				);
			}
		} else {
			try {
				const rawExtVersion = (context.extension?.packageJSON as { version?: unknown } | undefined)?.version;
				const extensionVersion = typeof rawExtVersion === 'string' && rawExtVersion.trim()
					? rawExtVersion.trim()
					: undefined;
				const hostForEngine: BslProHostContext = {
					...host,
					proPackVersion: verification.version,
					proPackSource: location.source,
					extensionVersion,
					recommendedProPackVersion: BSL_PRO_RECOMMENDED_VERSION,
				};
				let loaded: Partial<BslProModuleApi> | undefined;
				if (location.source === 'extension') {
					const nodeRequire = createRequire(__filename);
					loaded = nodeRequire(location.entryPath) as Partial<BslProModuleApi> | undefined;
				} else {
					loaded = loadExternalCjsModule<Partial<BslProModuleApi>>(location.entryPath, vscode);
				}

				if (loaded && typeof loaded.registerBslProEngine === 'function') {
					registration = await loaded.registerBslProEngine(context, hostForEngine);
					proAvailable = true;
					const verLabel = verification.version ? ` v${verification.version}` : '';
					log.info(
						`Загружен движок 1C-AGY BSL Pro${verLabel} (источник: ${location.source}, путь: ${location.rootDir}).`
					);
					if (isProPackOutdated(verification.version, BSL_PRO_RECOMMENDED_VERSION)) {
						log.warn(
							`Доступно обновление пакета 1C-AGY BSL Pro v${verification.version} (рекомендуемая версия: v${BSL_PRO_RECOMMENDED_VERSION}, источник: ${location.source}, путь: ${location.rootDir}).`
						);
					}
				} else {
					log.warn('Модуль BSL Pro найден, но не экспортирует registerBslProEngine.');
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				log.warn(`Не удалось загрузить модуль BSL Pro (${location.source}): ${message}`);
				registration = undefined;
				proAvailable = false;
			}
		}
	}

	await vscode.commands.executeCommand('setContext', BSL_PRO_AVAILABLE_CONTEXT, proAvailable);

	const runHandler = async (
		handler: (() => Promise<void>) | undefined
	): Promise<void> => {
		if (!proAvailable || !registration || isEngineDisabled()) {
			void vscode.window.showInformationMessage(INACTIVE_MESSAGE);
			return;
		}
		if (!handler) {
			void vscode.window.showInformationMessage('Команда BSL Pro не реализована в текущей версии модуля.');
			return;
		}
		await handler();
	};

	const commandDisposables: vscode.Disposable[] = [
		vscode.commands.registerCommand('1c-agy-tools.bsl.reindex', () =>
			runHandler(registration?.reindexProject)
		),
		vscode.commands.registerCommand('1c-agy-tools.bsl.generateBslLsConfig', () =>
			runHandler(registration?.generateBslLsConfig)
		),
		vscode.commands.registerCommand('1c-agy-tools.bsl.runBslLsDiffAnalysis', () =>
			runHandler(registration?.runBslLsDiffAnalysis)
		),
		vscode.commands.registerCommand('1c-agy-tools.bsl.installProPack', () =>
			installProPackCommand(log)
		),
		vscode.commands.registerCommand('1c-agy-tools.bsl.removeProPack', () =>
			removeProPackCommand(log)
		),
	];

	return [
		currentProjectSub,
		currentProjectEmitter,
		...commandDisposables,
		...(registration?.disposables ?? []),
	];
}
