/**
 * Команды «1С: Проект»: выбор текущего проекта, список, инициализация и действия над строками вида.
 * @module projects/workspaceProjectCommands
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { isAgentOptions, isPlainObject } from '../../shared/agentGate';
import {
	COMPARE_OPEN_COMMAND,
	type CompareOpenArgs,
	type CompareOpenSourceArg,
} from '../../shared/compareCommandContract';
import { parseDotEnv } from '../../shared/dotEnv';
import {
	readInfobaseLinksSync,
	type InfobaseLinkEntry,
	type InfobaseLinksFile,
} from '../../shared/infobaseLinksContract';
import { infobaseConnectionString, readInfobases } from '../../shared/infobaseList';
import { notifyQuiet } from '../../shared/notify';
import { resolveProjectLayout, sourceEntry } from '../../shared/projectLayout';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';
import {
	projectOverride,
	projectRootKey,
	runWithProject,
	sameProjectRoot,
	type ProjectCandidate,
	type WorkspaceProject,
} from '../../shared/workspaceProjects';
import {
	assertSafeDevIbConnection,
	parseAllowedDbs,
	parseProtectedIbPatterns,
} from '../configuration/incrementalSyncCore';
import {
	initializeProjectInteractive,
	initializeProjectResult,
	type ProjectInitializationData,
} from './projectInitialization';
import { listProjectsResult, selectionFailure, selectProjectByRoot, type ProjectCommandResult } from './projectList';
import { candidateName } from './projectPresentation';
import { pickWorkspaceProject } from './workspaceProjectPicker';
import type { WorkspaceProjectsSource } from './workspaceProjectsSource';

/** Узел вида «Рабочая область». */
export type WorkspaceProjectsNode =
	| { readonly kind: 'project'; readonly project: WorkspaceProject }
	| { readonly kind: 'extraConfiguration'; readonly candidate: ProjectCandidate }
	| { readonly kind: 'candidates' }
	| { readonly kind: 'candidate'; readonly candidate: ProjectCandidate };

const WORKSPACE_PROJECT_NODE_KINDS = new Set<string>(['project', 'extraConfiguration', 'candidates', 'candidate']);

/** Проверяет, является ли значение узлом вида «Рабочая область». */
export function isWorkspaceProjectsNode(value: unknown): value is WorkspaceProjectsNode {
	return (
		typeof value === 'object' &&
		value !== null &&
		WORKSPACE_PROJECT_NODE_KINDS.has(String((value as { kind?: unknown }).kind))
	);
}

/**
 * Корень строки вида: проект, вторая конфигурация или не проект.
 *
 * @param node - Узел вида
 */
export function nodeRoot(node: WorkspaceProjectsNode): string | undefined {
	switch (node.kind) {
		case 'project':
			return node.project.root;
		case 'extraConfiguration':
		case 'candidate':
			return node.candidate.root;
		default:
			return undefined;
	}
}

/**
 * Корень из аргумента команды: строка, `{ root }`, узел вида или файловый Uri.
 *
 * @param arg - Первый аргумент команды
 */
export function rootArgument(arg: unknown): string | undefined {
	if (typeof arg === 'string') {
		return arg.trim() || undefined;
	}
	if (arg instanceof vscode.Uri) {
		return arg.scheme === 'file' ? arg.fsPath : undefined;
	}
	if (isWorkspaceProjectsNode(arg)) {
		return nodeRoot(arg);
	}
	if (isPlainObject(arg)) {
		const root = arg.root;
		return typeof root === 'string' && root.trim() !== '' ? root.trim() : undefined;
	}
	return undefined;
}

/** Вызов ждёт результат или пришёл от агента. */
function wantsResult(args: readonly unknown[]): boolean {
	return (
		isAgentOptions(args[0]) ||
		args.some((arg) => typeof arg === 'object' && arg !== null && (arg as { wait?: unknown }).wait === true)
	);
}

/** Каталог из опций агента. */
function projectPathOption(args: readonly unknown[]): string | undefined {
	for (const arg of args) {
		const value = typeof arg === 'object' && arg !== null ? (arg as { projectPath?: unknown }).projectPath : undefined;
		if (typeof value === 'string' && value.trim() !== '') {
			return value.trim();
		}
	}
	return undefined;
}

/**
 * Инициализация проекта из команды. Агенту результат без вопросов: каталог из `root`,
 * `projectPath` или корня вызова; пользователю вопросы в окнах.
 *
 * @param source - Проекты окна
 * @param arg - Первый аргумент команды
 * @param opts - Опции вызова
 */
export async function initializeProjectCommand(
	source: WorkspaceProjectsSource,
	arg?: unknown,
	opts?: unknown
): Promise<ProjectCommandResult<ProjectInitializationData> | undefined> {
	const args = [arg, opts];
	if (wantsResult(args)) {
		return initializeProjectResult(source, rootArgument(arg) ?? projectPathOption(args) ?? projectOverride());
	}
	await initializeProjectInteractive(source, rootArgument(arg));
	return undefined;
}

/** Проект-цель для сравнения. */
export interface CompareProjectTarget {
	readonly root: string;
	readonly label?: string;
}

/** Извлекает уникальные цели для сравнения из выделения дерева или аргументов команды. */
export function resolveCompareTargetsFromSelection(items: readonly unknown[]): CompareProjectTarget[] {
	const targets: CompareProjectTarget[] = [];
	const seen = new Set<string>();
	for (const item of items) {
		const root = rootArgument(item);
		if (!root) {
			continue;
		}
		const key = projectRootKey(root);
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		let label: string | undefined;
		if (isWorkspaceProjectsNode(item)) {
			if (item.kind === 'project') {
				label = item.project.configuration?.name || item.project.name;
			} else if (item.kind === 'extraConfiguration' || item.kind === 'candidate') {
				label = item.candidate.configuration.name || item.candidate.name;
			}
		} else if (isPlainObject(item) && typeof item.label === 'string' && item.label.trim() !== '') {
			label = item.label.trim();
		}
		targets.push({ root, ...(label ? { label } : {}) });
	}
	return targets;
}

/** Формирует аргументы команды {@link COMPARE_OPEN_COMMAND} для 1–3 выбранных проектов (окна или диска). */
export function buildCompareOpenArgs(
	targets: readonly CompareProjectTarget[],
	isInWindow?: (root: string) => boolean
): CompareOpenArgs | undefined {
	if (targets.length === 0 || targets.length > 3) {
		return undefined;
	}
	const toSource = (target: CompareProjectTarget): CompareOpenSourceArg => {
		const inWindow = isInWindow ? isInWindow(target.root) !== false : true;
		return {
			kind: inWindow ? 'workspaceProject' : 'fileSystem',
			target: target.root,
			label: target.label?.trim() || path.basename(target.root),
		};
	};
	return {
		mode: targets.length === 3 ? 'threeWay' : 'twoWay',
		main: toSource(targets[0]),
		...(targets[1] ? { other: toSource(targets[1]) } : {}),
		...(targets[2] ? { ancestor: toSource(targets[2]) } : {}),
	};
}

/** Дополнительные привязки дерева для команд проектов. */
export interface RegisterWorkspaceProjectCommandsOptions {
	readonly treeView?: Pick<vscode.TreeView<WorkspaceProjectsNode>, 'selection'>;
	readonly refreshView?: () => void;
}

function defaultLinkedInfobase(root: string): InfobaseLinkEntry | undefined {
	const linksFile = readInfobaseLinksSync(root);
	if (linksFile.links.length === 0) {
		return undefined;
	}
	return (
		(linksFile.defaultLinkId ? linksFile.links.find((item) => item.id === linksFile.defaultLinkId) : undefined) ??
		linksFile.links.find((item) => item.isDefault === true) ??
		linksFile.links[0]
	);
}

async function readEnvMapSafe(root: string): Promise<Map<string, string>> {
	try {
		const raw = await fs.readFile(path.join(root, '.env'), 'utf8');
		return parseDotEnv(raw, (name) => process.env[name]);
	} catch {
		return new Map();
	}
}

async function linkProjectToInfobaseInteractive(root: string, refreshView?: () => void): Promise<void> {
	const envMap = await readEnvMapSafe(root);
	const envConn = envMap.get('DEV_IB_CONNECTION')?.trim() || envMap.get('IB_CONNECTION')?.trim() || '';
	const infobases = readInfobases();

	interface PickOption extends vscode.QuickPickItem {
		readonly sourceKind: 'infobase' | 'env' | 'manual';
		readonly connect?: string;
		readonly ibName?: string;
		readonly infobaseId?: string;
	}

	const items: PickOption[] = [];
	if (envConn) {
		items.push({
			label: '$(plug) Из .env (DEV_IB_CONNECTION)',
			description: infobaseConnectionString(envConn),
			sourceKind: 'env',
			connect: envConn,
			ibName: envMap.get('DEV_IB_NAME')?.trim() || 'DEV_IB',
		});
	}
	for (const entry of infobases) {
		items.push({
			label: entry.name,
			description: infobaseConnectionString(entry.connect),
			detail: entry.folder === '/' ? undefined : entry.folder,
			sourceKind: 'infobase',
			connect: entry.connect,
			ibName: entry.name,
			infobaseId: entry.id,
		});
	}
	items.push({
		label: '$(edit) Ввести строку подключения вручную…',
		description: 'Srvr="...";Ref="..."; или File="...";',
		sourceKind: 'manual',
	});

	const picked = await vscode.window.showQuickPick(items, {
		title: 'Привязать проект к информационной базе',
		placeHolder: 'Выберите ИБ из списка платформы или укажите строку подключения',
		matchOnDescription: true,
	});
	if (!picked) {
		return;
	}

	let name = picked.ibName ?? '';
	let connect = picked.connect ?? '';
	let infobaseId = picked.infobaseId;

	if (picked.sourceKind === 'manual') {
		const inputConnect = await vscode.window.showInputBox({
			title: 'Строка подключения к ИБ',
			prompt: 'Укажите строку подключения (Srvr="...";Ref="..."; или File="...";)',
			placeHolder: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
		});
		if (!inputConnect?.trim()) {
			return;
		}
		connect = inputConnect.trim();
		const inputName = await vscode.window.showInputBox({
			title: 'Отображаемое имя ИБ',
			prompt: 'Имя базы для отображения в дереве проектов',
			value: connect.match(/Ref\s*=\s*"([^"]+)"/i)?.[1] ?? path.basename(root),
		});
		if (!inputName?.trim()) {
			return;
		}
		name = inputName.trim();
		infobaseId = undefined;
	}

	try {
		assertSafeDevIbConnection(
			connect,
			envMap.get('SYNC_IB_CONNECTION'),
			parseProtectedIbPatterns(envMap.get('PROTECTED_IB_PATTERNS')),
			parseAllowedDbs(envMap.get('RUNTIME_1C_ALLOWED_DBS'))
		);
	} catch (error) {
		void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
		return;
	}

	const existing = readInfobaseLinksSync(root);
	const id =
		infobaseId?.trim() ||
		crypto.createHash('sha256').update(`${name}\0${connect}`, 'utf8').digest('hex').slice(0, 12);
	const now = new Date().toISOString();
	const nextEntry: InfobaseLinkEntry = {
		id,
		name,
		connect,
		...(infobaseId ? { infobaseId } : {}),
		isDefault: true,
		pinned: true,
		source: picked.sourceKind === 'env' ? 'env' : 'manual',
		updatedAt: now,
	};
	const remaining = existing.links
		.filter((item) => item.id !== id && item.connect.toLowerCase() !== connect.toLowerCase())
		.map((item): InfobaseLinkEntry => {
			const copy = { ...item };
			delete (copy as { isDefault?: boolean }).isDefault;
			return copy;
		});
	const nextFile: InfobaseLinksFile = {
		version: 1,
		defaultLinkId: id,
		links: [nextEntry, ...remaining],
	};

	const targetFile = path.resolve(root, AGT_INFOBASE_LINKS_REL_PATH);
	await fs.mkdir(path.dirname(targetFile), { recursive: true });
	await fs.writeFile(targetFile, `${JSON.stringify(nextFile, null, 2)}\n`, 'utf8');
	refreshView?.();
	notifyQuiet(`Проект привязан к ИБ «${name}»`);
}

/**
 * Регистрирует команды проектов рабочей области.
 *
 * @param source - Проекты окна
 * @param showNoProjects - Сообщение, что проектов нет
 * @param options - Привязки дерева для мультивыбора и обновления
 */
export function registerWorkspaceProjectCommands(
	source: WorkspaceProjectsSource,
	showNoProjects: () => void,
	options: RegisterWorkspaceProjectCommandsOptions = {}
): vscode.Disposable[] {
	const selectInteractively = async (): Promise<void> => {
		const pick = await pickWorkspaceProject(source, showNoProjects);
		if (!pick) {
			return;
		}
		if (pick.kind === 'project') {
			await source.selectProject(pick.root);
			return;
		}
		const answer = await vscode.window.showInformationMessage(
			`«${candidateName(pick.candidate)}» не инициализирован как проект AGY: в ${pick.candidate.root} нет .agt/infobase-links.json. Инициализировать проект?`,
			'Инициализировать проект'
		);
		if (answer) {
			await initializeProjectInteractive(source, pick.candidate.root);
		}
	};

	const targetRoot = (arg: unknown): string | undefined => rootArgument(arg) ?? source.selectedRoot();

	const runProjectAction = async (arg: unknown, fn: (root: string) => Promise<void> | void): Promise<void> => {
		const root = targetRoot(arg);
		if (root === undefined) {
			showNoProjects();
			return;
		}
		await runWithProject(root, () => fn(root));
	};

	return [
		vscode.commands.registerCommand('1c-agy-tools.project.select', async (arg?: unknown, opts?: unknown) => {
			const root = rootArgument(arg);
			const agent = wantsResult([arg, opts]);
			if (root === undefined) {
				if (agent) {
					return selectionFailure('Передайте корень проекта в параметре root.', source);
				}
				await selectInteractively();
				return undefined;
			}
			const result = await selectProjectByRoot(source, root);
			if (!result.success && !agent) {
				void vscode.window.showErrorMessage(result.stderr);
			}
			return result;
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.makeCurrent', async (arg?: unknown) => {
			const root = rootArgument(arg);
			if (root !== undefined) {
				await source.selectProject(root);
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.list', async (arg?: unknown, opts?: unknown) => {
			if (wantsResult([arg, opts])) {
				return listProjectsResult(source);
			}
			await selectInteractively();
			return undefined;
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.initialize', (arg?: unknown, opts?: unknown) =>
			initializeProjectCommand(source, arg, opts)
		),
		vscode.commands.registerCommand('1c-agy-tools.project.separateConfiguration', async (arg?: unknown) => {
			const root = rootArgument(arg);
			if (root !== undefined) {
				await initializeProjectInteractive(source, root);
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.openInNewWindow', async (arg?: unknown) => {
			const root = targetRoot(arg);
			if (root !== undefined) {
				await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(root), { forceNewWindow: true });
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.revealInExplorer', async (arg?: unknown) => {
			const root = targetRoot(arg);
			if (root !== undefined) {
				await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(root));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.openTerminal', async (arg?: unknown) => {
			const root = targetRoot(arg);
			if (root !== undefined) {
				await vscode.commands.executeCommand('workbench.action.terminal.newWithCwd', { cwd: root });
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.copyPath', async (arg?: unknown) => {
			const root = targetRoot(arg);
			if (root !== undefined) {
				await vscode.env.clipboard.writeText(root);
				notifyQuiet('Путь проекта скопирован');
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.refresh', () => source.refresh()),
		vscode.commands.registerCommand('1c-agy-tools.project.compare', async (arg?: unknown, selectedArgs?: unknown) => {
			const treeSelection = options.treeView?.selection ?? [];
			const rawItems: readonly unknown[] = Array.isArray(selectedArgs) && selectedArgs.length > 0
				? selectedArgs
				: treeSelection.length >= 2 && (arg === undefined || treeSelection.includes(arg as WorkspaceProjectsNode))
					? treeSelection
					: arg !== undefined
						? [arg]
						: treeSelection;

			const targets = resolveCompareTargetsFromSelection(rawItems);
			if (targets.length > 3) {
				void vscode.window.showWarningMessage('Для сравнения и объединения выберите не более 3 проектов.');
				return;
			}
			if (targets.length === 0) {
				const fallbackRoot = source.selectedRoot();
				const args: CompareOpenArgs = fallbackRoot
					? buildCompareOpenArgs([{ root: fallbackRoot }]) ?? { mode: 'twoWay' }
					: { mode: 'twoWay' };
				await vscode.commands.executeCommand(COMPARE_OPEN_COMMAND, args);
				return;
			}
			const snapshot = source.snapshotNow();
			const knownProjects = snapshot.complete ? snapshot.projects : await source.listProjects();
			const isInWindow = (root: string): boolean => knownProjects.some((p) => sameProjectRoot(p.root, root));
			const compareArgs = buildCompareOpenArgs(targets, isInWindow);
			if (compareArgs) {
				await vscode.commands.executeCommand(COMPARE_OPEN_COMMAND, compareArgs);
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.linkInfobase', (arg?: unknown) =>
			runProjectAction(arg, (root) => linkProjectToInfobaseInteractive(root, options.refreshView))
		),
		vscode.commands.registerCommand('1c-agy-tools.project.updateInfobase', (arg?: unknown) =>
			runProjectAction(arg, async (root) => {
				const allCommands = await vscode.commands.getCommands(true);
				const linked = defaultLinkedInfobase(root);
				if (allCommands.includes('1c-agy-tools.infobaseList.updateFromProject')) {
					await vscode.commands.executeCommand('1c-agy-tools.infobaseList.updateFromProject', {
						projectRoot: root,
						...(linked ? { link: linked } : {}),
					});
					return;
				}
				await vscode.commands.executeCommand('1c-agy-tools.repoSync.updateDevIbFromEdt');
			})
		),
		vscode.commands.registerCommand('1c-agy-tools.project.runEnterprise', (arg?: unknown) =>
			runProjectAction(arg, async (root) => {
				const linked = defaultLinkedInfobase(root);
				await vscode.commands.executeCommand('1c-agy-tools.run.enterprise', {
					projectPath: root,
					...(linked ? { ibConnection: linked.connect, ...(linked.ibUser ? { ibUser: linked.ibUser } : {}) } : {}),
				});
			})
		),
		vscode.commands.registerCommand('1c-agy-tools.project.runDesigner', (arg?: unknown) =>
			runProjectAction(arg, async (root) => {
				const linked = defaultLinkedInfobase(root);
				await vscode.commands.executeCommand('1c-agy-tools.run.designer', {
					projectPath: root,
					...(linked ? { ibConnection: linked.connect, ...(linked.ibUser ? { ibUser: linked.ibUser } : {}) } : {}),
				});
			})
		),
		vscode.commands.registerCommand('1c-agy-tools.project.validateEdt', (arg?: unknown) =>
			runProjectAction(arg, async () => {
				await vscode.commands.executeCommand('1c-agy-tools.edt.validate');
			})
		),
		vscode.commands.registerCommand('1c-agy-tools.project.openProperties', (arg?: unknown) =>
			runProjectAction(arg, async (root) => {
				const layout = await resolveProjectLayout(root).catch(() => undefined);
				const target = layout?.configuration ?? layout?.extensions[0];
				if (!target) {
					void vscode.window.showWarningMessage('У выбранного проекта не найдена конфигурация или расширение.');
					return;
				}
				const entryFile = sourceEntry(target);
				if (target.format === 'edt') {
					await vscode.commands.executeCommand('1c-agy-tools.metadata.openProperties', vscode.Uri.file(entryFile));
					return;
				}
				const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(entryFile));
				await vscode.window.showTextDocument(doc);
			})
		),
	];
}
