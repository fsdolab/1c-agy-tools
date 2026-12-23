/**
 * Команды списка информационных баз: запуск через 1cestart/1cv8, CRUD по ibases.v8i,
 * привязки к проекту (.agt/infobase-links.json + SecretStorage), мастер создания EDT-проекта,
 * нативные операции (/LoadConfigFromFiles, /DumpCfg, /LoadCfg, /DumpIB, /RestoreIB, /CheckConfig),
 * запуск отладки RDBG и сравнение ИБ с проектом.
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	infobaseConnectionString,
	readInfobases,
	startupDirectory,
	type InfobaseEntry,
} from '../../shared/infobaseList';
import { logger } from '../../shared/logger';
import {
	listPlatformVersionsInRoots,
	PLATFORM_PATH_SETTING_TITLE,
} from '../../shared/platformBinary';
import { projectPlatformRoots, projectPlatformVersion } from '../../shared/platformSettings';
import { currentRoot, onDidChangeCurrentProject } from '../../shared/workspaceProjects';
import { ensureWorkspaceTrusted } from '../../shared/workspaceTrust';
import { parseIbConnectionArgs } from '../repoSync/repoSyncCore';
import {
	CESTART_NOT_FOUND_MESSAGE,
	launchInfobase,
	launchStartWindow,
	shouldPassIbName,
	type CestartMode,
} from './cestart';
import { openInfobaseImportPanel } from './infobaseImportPanel';
import { launchEdtStart } from './edtStart';
import { extractServerTarget } from './ibasesStudioModel';

/** Минимальный интерфейс обновления и фильтрации списка ИБ (поддерживается TreeView и Studio WebviewView). */
export interface IbasesViewController {
	refresh(): void;
	getFilter(): string;
	setFilter(query: string): void;
}
import {
	assertSafeInfobaseOperation,
	deleteInfobasePassword,
	getInfobaseLaunchProfile,
	readInfobaseLinksSync,
	removeInfobaseLink,
	saveInfobaseLaunchProfile,
	storeInfobasePassword,
	togglePinnedInfobaseLink,
	upsertInfobaseLink,
	type InfobaseClientKind,
	type InfobaseLinkEntry,
} from './infobaseLinksStore';
import {
	checkInfobaseConfig,
	compareInfobaseWithProject,
	dumpConfigToFile,
	dumpInfobaseToDt,
	launchInfobaseRdbgDebug,
	linkEntryToInfobaseLike,
	loadConfigFromFile,
	pickWorkspaceProjectForIb,
	resolvePlatformBinaryForIb,
	restoreInfobaseFromDt,
	updateInfobaseFromProject,
} from './infobaseNativeOps';
import {
	addInfobaseEntry,
	defaultPersonalV8iPath,
	deleteInfobaseEntry,
	executeCreateInfobase,
	moveInfobaseFolder,
	updateInfobaseEntry,
} from './infobaseV8iMutator';
import { IbaseFolderItem, IbaseItem } from './nodes';

const log = logger.scope('ibases');

const ENTERPRISE_BUTTON: vscode.QuickInputButton = {
	iconPath: new vscode.ThemeIcon('play'),
	tooltip: 'Предприятие',
};

const DESIGNER_BUTTON: vscode.QuickInputButton = {
	iconPath: new vscode.ThemeIcon('tools'),
	tooltip: 'Конфигуратор',
};

/** Строка выбора базы в палитре. */
interface IbasePickItem extends vscode.QuickPickItem {
	readonly entry: InfobaseEntry;
}

function splitExtraLaunchArgs(raw: string): string[] {
	const result: string[] = [];
	const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
	let match: RegExpExecArray | null;
	while ((match = re.exec(raw)) !== null) {
		result.push(match[1] ?? match[2] ?? match[3]);
	}
	return result;
}

/**
 * Запускает базу и показывает ошибку, если запуск не удался.
 * Если в «Параметры запуска ИБ…» заданы версия, тип клиента или доп. аргументы —
 * запускает нужный `1cv8c` / `1cv8` напрямую; иначе использует `1cestart /AppAutoCheckVersion`.
 */
async function runInfobase(
	entry: InfobaseEntry,
	mode: CestartMode,
	context?: vscode.ExtensionContext
): Promise<void> {
	const projRoot = currentRoot();
	try {
		assertSafeInfobaseOperation(entry.connect, projRoot);
	} catch (err) {
		void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
		return;
	}

	const profile = getInfobaseLaunchProfile(entry, projRoot, context?.globalState);
	const hasDirectOverride = Boolean(
		profile.platformVersion ||
			(profile.clientKind && profile.clientKind !== 'auto') ||
			profile.extraArgs ||
			profile.ibUser
	);

	if (hasDirectOverride) {
		const tool = mode === 'DESIGNER' ? '1cv8' : profile.clientKind === 'thick' ? '1cv8' : '1cv8c';
		const bin = resolvePlatformBinaryForIb(tool, entry.version, projRoot, profile.platformVersion);
		if (!bin) {
			void vscode.window.showErrorMessage(
				`Не найден ${tool}${profile.platformVersion ? ` версии ${profile.platformVersion}` : ''}. Укажите каталог установки в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
			);
			return;
		}
		const ibArgs = parseIbConnectionArgs(entry.connect);
		if (ibArgs.length === 0) {
			void vscode.window.showErrorMessage(`Не удалось разобрать строку подключения: ${entry.connect}`);
			return;
		}
		const args = [mode, ...ibArgs];
		if (profile.ibUser) {
			args.push('/N', profile.ibUser);
		}
		if (profile.extraArgs) {
			args.push(...splitExtraLaunchArgs(profile.extraArgs));
		}
		const child = spawn(bin, args, {
			detached: true,
			stdio: 'ignore',
			windowsHide: false,
		});
		child.unref();
		log.info(`прямой запуск ${mode} «${entry.name}»: ${bin} ${args.join(' ')}`);
		return;
	}

	const result = launchInfobase(entry.name, mode, {
		roots: projectPlatformRoots(),
		connect: entry.connect,
		useIbName: shouldPassIbName(
			entry.name,
			readInfobases().map((item) => item.name)
		),
	});
	if (result.ok) {
		log.info(`запуск ${mode} «${entry.name}»: ${result.binary} ${result.args.join(' ')}`);
		return;
	}
	await showLaunchFailure(result.message);
}

/** Открывает окно запуска платформы со списком баз. */
async function openStartWindow(): Promise<void> {
	const result = launchStartWindow({ roots: projectPlatformRoots() });
	if (result.ok) {
		log.info(`окно запуска платформы: ${result.binary}`);
		return;
	}
	await showLaunchFailure(result.message);
}

/**
 * Показывает, почему запуск не удался; без стартера предлагает открыть настройку каталога платформы.
 */
async function showLaunchFailure(message: string): Promise<void> {
	log.warn(message);
	if (message !== CESTART_NOT_FOUND_MESSAGE) {
		void vscode.window.showErrorMessage(message);
		return;
	}
	const choice = await vscode.window.showErrorMessage(message, 'Настройки');
	if (choice === 'Настройки') {
		await vscode.commands.executeCommand('workbench.action.openSettings', '1c-agy-tools.platform.path');
	}
}

/** Открывает окно 1C:EDT Start. */
function openEdtStart(): void {
	const result = launchEdtStart();
	if (result.ok) {
		log.info(`окно 1C:EDT Start: ${result.binary} ${result.args.join(' ')}`);
		return;
	}
	log.warn(result.message);
	void vscode.window.showErrorMessage(result.message);
}

function ibaseItemFrom(node: unknown): IbaseItem | undefined {
	return node instanceof IbaseItem ? node : undefined;
}

function ibaseEntryFrom(node: unknown): InfobaseEntry | undefined {
	return node instanceof IbaseItem ? node.entry : undefined;
}

async function resolveTargetEntry(node: unknown, title: string): Promise<InfobaseEntry | undefined> {
	const direct = ibaseEntryFrom(node);
	if (direct) {
		return direct;
	}
	const items = pickItems();
	if (items.length === 0) {
		void vscode.window.showInformationMessage('В списке информационных баз 1С нет ни одной базы.');
		return undefined;
	}
	const picked = await vscode.window.showQuickPick(items, {
		title,
		placeHolder: 'Выберите информационную базу',
		matchOnDescription: true,
		matchOnDetail: true,
	});
	return picked?.entry;
}

/**
 * Собирает строки QuickPick из текущего списка платформы.
 */
function pickItems(): IbasePickItem[] {
	return readInfobases()
		.map((entry) => ({
			label: entry.name,
			description: infobaseConnectionString(entry.connect),
			detail: entry.folder === '/' ? undefined : entry.folder,
			buttons: [ENTERPRISE_BUTTON, DESIGNER_BUTTON],
			entry,
		}))
		.sort(
			(left, right) =>
				(left.detail ?? '').localeCompare(right.detail ?? '', 'ru') ||
				left.label.localeCompare(right.label, 'ru')
		);
}

/**
 * Показывает список баз в палитре и запускает выбранную.
 */
async function showInfobaseList(): Promise<void> {
	const items = pickItems();
	if (items.length === 0) {
		void vscode.window.showInformationMessage('В списке информационных баз 1С нет ни одной базы.');
		return;
	}

	const pick = vscode.window.createQuickPick<IbasePickItem>();
	pick.title = 'Информационные базы 1С';
	pick.placeholder = 'База для запуска';
	pick.matchOnDescription = true;
	pick.matchOnDetail = true;
	pick.items = items;

	const finished = new Promise<void>((resolve) => {
		const done = (): void => {
			pick.dispose();
			resolve();
		};
		pick.onDidTriggerItemButton((event) => {
			pick.hide();
			const mode: CestartMode = event.button.tooltip === DESIGNER_BUTTON.tooltip ? 'DESIGNER' : 'ENTERPRISE';
			void runInfobase(event.item.entry, mode);
		});
		pick.onDidAccept(() => {
			const chosen = pick.selectedItems[0];
			pick.hide();
			if (chosen) {
				void runInfobase(chosen.entry, 'ENTERPRISE');
			}
		});
		pick.onDidHide(() => {
			done();
		});
	});

	pick.show();
	await finished;
}

async function addEntryWizard(provider: IbasesViewController, folderArg?: unknown): Promise<void> {
	const defaultFolder = folderArg instanceof IbaseFolderItem ? folderArg.folderPath : '/';
	const kind = await vscode.window.showQuickPick(
		[
			{ label: 'Серверная информационная база', mode: 'server' as const },
			{ label: 'Файловая информационная база', mode: 'file' as const },
		],
		{ title: 'Добавить информационную базу в ibases.v8i' }
	);
	if (!kind) {
		return;
	}

	const name = (
		await vscode.window.showInputBox({
			title: 'Название информационной базы',
			prompt: 'Имя базы в списке 1С',
			validateInput: (v) => (!v.trim() ? 'Укажите имя базы' : undefined),
		})
	)?.trim();
	if (!name) {
		return;
	}

	let connect = '';
	if (kind.mode === 'file') {
		const pickedDir = await vscode.window.showOpenDialog({
			title: 'Выберите каталог файловой информационной базы',
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: false,
		});
		if (!pickedDir?.[0]) {
			return;
		}
		connect = `File="${pickedDir[0].fsPath}";`;
	} else {
		const serverHost = (
			await vscode.window.showInputBox({
				title: 'Сервер 1С:Предприятия',
				prompt: 'Имя или адрес сервера (например, 127.0.0.1 или srv-1c:1541)',
				value: '127.0.0.1',
				validateInput: (v) => (!v.trim() ? 'Укажите сервер' : undefined),
			})
		)?.trim();
		if (!serverHost) {
			return;
		}
		const ref = (
			await vscode.window.showInputBox({
				title: 'Имя базы на сервере (Ref)',
				prompt: 'Идентификатор информационной базы в кластере',
				value: name,
				validateInput: (v) => (!v.trim() ? 'Укажите имя базы в кластере' : undefined),
			})
		)?.trim();
		if (!ref) {
			return;
		}
		connect = `Srvr="${serverHost}";Ref="${ref}";`;
	}

	try {
		assertSafeInfobaseOperation(connect, currentRoot());
	} catch (err) {
		void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
		return;
	}

	const folder = (
		await vscode.window.showInputBox({
			title: 'Папка в списке баз',
			prompt: 'Например: / или /Разработка',
			value: defaultFolder,
		})
	)?.trim();
	if (folder === undefined) {
		return;
	}

	if (kind.mode === 'file') {
		const createEmpty = await vscode.window.showQuickPick(
			[
				{ label: 'Только добавить запись в ibases.v8i', create: false },
				{ label: 'Создать новую пустую файловую ИБ (1cv8 CREATEINFOBASE) и добавить в список', create: true },
			],
			{ title: 'Создание файловой ИБ' }
		);
		if (!createEmpty) {
			return;
		}
		if (createEmpty.create) {
			if (!ensureWorkspaceTrusted('создание информационной базы 1cv8 CREATEINFOBASE')) {
				return;
			}
			const bin1cv8 = resolvePlatformBinaryForIb('1cv8');
			if (!bin1cv8) {
				void vscode.window.showErrorMessage(
					`Не найден 1cv8. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
				);
				return;
			}
			const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-createib-'));
			const outLog = path.join(tmpDir, 'createib.log');
			try {
				const res = await vscode.window.withProgress(
					{ location: vscode.ProgressLocation.Notification, title: `Создание ИБ «${name}»` },
					() =>
						executeCreateInfobase({
							binary1cv8: bin1cv8,
							connectionString: connect,
							outLogPath: outLog,
							projectRoot: currentRoot(),
						})
				);
				if (!res.ok) {
					void vscode.window.showErrorMessage(res.error ?? 'Ошибка создания ИБ.');
					return;
				}
			} finally {
				await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
			}
		}
	}

	try {
		addInfobaseEntry(defaultPersonalV8iPath(), { name, connect, folder: folder || '/' });
		provider.refresh();
		void vscode.window.showInformationMessage(`База «${name}» добавлена в ibases.v8i.`);
	} catch (err) {
		void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
	}
}

async function editEntryWizard(provider: IbasesViewController, node: unknown): Promise<void> {
	const item = ibaseItemFrom(node);
	const entry = item?.entry ?? (await resolveTargetEntry(node, 'Изменить информационную базу'));
	if (!entry) {
		return;
	}
	if (item?.readOnly) {
		void vscode.window.showWarningMessage(
			`Запись «${entry.name}» принадлежит общему списку CommonInfoBases и доступна только для чтения.`
		);
		return;
	}

	const nextName = await vscode.window.showInputBox({
		title: `Переименовать / изменить ИБ «${entry.name}»`,
		prompt: 'Имя базы',
		value: entry.name,
		validateInput: (v) => (!v.trim() ? 'Имя базы не может быть пустым' : undefined),
	});
	if (nextName === undefined) {
		return;
	}
	const nextConnect = await vscode.window.showInputBox({
		title: `Строка подключения (${nextName.trim()})`,
		prompt: 'Srvr="...";Ref="..."; или File="...";',
		value: entry.connect,
		validateInput: (v) => (!v.trim() ? 'Строка подключения не может быть пустой' : undefined),
	});
	if (nextConnect === undefined) {
		return;
	}
	const nextFolder = await vscode.window.showInputBox({
		title: 'Папка в списке баз',
		value: entry.folder || '/',
	});
	if (nextFolder === undefined) {
		return;
	}
	const nextVersion = await vscode.window.showInputBox({
		title: 'Версия платформы (опционально)',
		prompt: 'Например: 8.3.27 или пусто',
		value: entry.version ?? '',
	});
	if (nextVersion === undefined) {
		return;
	}

	try {
		updateInfobaseEntry(
			defaultPersonalV8iPath(),
			{ id: entry.id, name: entry.name, connect: entry.connect },
			{
				name: nextName.trim(),
				connect: nextConnect.trim(),
				folder: nextFolder.trim() || '/',
				version: nextVersion.trim(),
			},
			{ startupDir: startupDirectory(), projectRoot: currentRoot() }
		);
		provider.refresh();
		void vscode.window.showInformationMessage(`Запись «${nextName.trim()}» обновлена.`);
	} catch (err) {
		void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
	}
}

async function deleteEntryCommand(provider: IbasesViewController, node: unknown): Promise<void> {
	const item = ibaseItemFrom(node);
	const entry = item?.entry ?? (await resolveTargetEntry(node, 'Удалить ИБ из списка'));
	if (!entry) {
		return;
	}
	if (item?.readOnly) {
		void vscode.window.showWarningMessage(
			`Запись «${entry.name}» принадлежит общему списку CommonInfoBases и доступна только для чтения.`
		);
		return;
	}
	const confirm = await vscode.window.showWarningMessage(
		`Удалить информационную базу «${entry.name}» из списка ibases.v8i? (Сама база на диске/сервере удалена не будет.)`,
		{ modal: true },
		'Удалить'
	);
	if (confirm !== 'Удалить') {
		return;
	}
	try {
		const removed = deleteInfobaseEntry(
			defaultPersonalV8iPath(),
			{ id: entry.id, name: entry.name, connect: entry.connect },
			{ startupDir: startupDirectory() }
		);
		provider.refresh();
		if (removed) {
			void vscode.window.showInformationMessage(`База «${entry.name}» удалена из ibases.v8i.`);
		} else {
			void vscode.window.showWarningMessage(`База «${entry.name}» не найдена в личном ibases.v8i.`);
		}
	} catch (err) {
		void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
	}
}

async function moveFolderCommand(provider: IbasesViewController, node: unknown): Promise<void> {
	const item = ibaseItemFrom(node);
	const entry = item?.entry ?? (await resolveTargetEntry(node, 'Переместить ИБ в папку'));
	if (!entry) {
		return;
	}
	if (item?.readOnly) {
		void vscode.window.showWarningMessage(
			`Запись «${entry.name}» принадлежит общему списку CommonInfoBases и доступна только для чтения.`
		);
		return;
	}
	const nextFolder = await vscode.window.showInputBox({
		title: `Переместить «${entry.name}» в папку`,
		prompt: 'Путь папки (например, / или /Демо)',
		value: entry.folder || '/',
	});
	if (nextFolder === undefined) {
		return;
	}
	try {
		moveInfobaseFolder(
			defaultPersonalV8iPath(),
			{ id: entry.id, name: entry.name, connect: entry.connect },
			nextFolder.trim() || '/',
			{ startupDir: startupDirectory(), projectRoot: currentRoot() }
		);
		provider.refresh();
	} catch (err) {
		void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
	}
}

async function configureLaunchCommand(
	provider: IbasesViewController,
	context: vscode.ExtensionContext | undefined,
	node: unknown
): Promise<void> {
	const item = ibaseItemFrom(node);
	const entry = item?.entry ?? (await resolveTargetEntry(node, 'Параметры запуска ИБ'));
	if (!entry) {
		return;
	}
	const projRoot = currentRoot();
	const currentProfile = getInfobaseLaunchProfile(entry, projRoot, context?.globalState);
	const installedVersions = listPlatformVersionsInRoots(projectPlatformRoots(projRoot), '1cv8');
	const autoVersion = projectPlatformVersion(projRoot, { v8iVersion: entry.version });

	const versionItems: Array<vscode.QuickPickItem & { value: string }> = [
		{
			label: 'Авто',
			description: autoVersion
				? `сейчас определится: ${autoVersion}`
				: 'из v8i / PROJECT.PMF / 1cestart.cfg / максимальная установленная',
			value: '',
		},
		...installedVersions.map((ver) => ({
			label: ver,
			description: ver === currentProfile.platformVersion ? 'текущий выбор' : undefined,
			value: ver,
		})),
	];
	const pickedVersion = await vscode.window.showQuickPick(versionItems, {
		title: `Параметры запуска «${entry.name}» — шаг 1/3: Версия платформы`,
		placeHolder: currentProfile.platformVersion
			? `Текущая: ${currentProfile.platformVersion}`
			: 'Выберите версию платформы или «Авто»',
	});
	if (!pickedVersion) {
		return;
	}

	const clientItems: Array<vscode.QuickPickItem & { value: InfobaseClientKind }> = [
		{
			label: 'Авто (1cestart)',
			description: 'Штатный стартер 1С с /AppAutoCheckVersion (если нет доп. ключей и явной версии)',
			value: 'auto',
		},
		{
			label: 'Тонкий клиент (1cv8c)',
			description: 'Прямой запуск 1cv8c ENTERPRISE',
			value: 'thin',
		},
		{
			label: 'Толстый клиент (1cv8)',
			description: 'Прямой запуск 1cv8 ENTERPRISE',
			value: 'thick',
		},
	];
	const pickedClient = await vscode.window.showQuickPick(clientItems, {
		title: `Параметры запуска «${entry.name}» — шаг 2/3: Тип клиента`,
		placeHolder: `Текущий: ${currentProfile.clientKind ?? 'auto'}`,
	});
	if (!pickedClient) {
		return;
	}

	const extraArgs = await vscode.window.showInputBox({
		title: `Параметры запуска «${entry.name}» — шаг 3/3: Дополнительные аргументы`,
		prompt: 'Например: /Debug -http /DisableStartupDialogs (оставьте пустым, если не нужно)',
		value: currentProfile.extraArgs ?? '',
	});
	if (extraArgs === undefined) {
		return;
	}

	const saved = await saveInfobaseLaunchProfile(
		{ id: entry.id, infobaseId: entry.id, name: entry.name, connect: entry.connect },
		{
			platformVersion: pickedVersion.value,
			clientKind: pickedClient.value,
			ibUser: currentProfile.ibUser ?? item?.link?.ibUser,
			extraArgs,
		},
		projRoot,
		context?.globalState
	);
	provider.refresh();
	log.info(
		`обновлены параметры запуска «${entry.name}»: version=${saved.platformVersion ?? 'auto'}, client=${saved.clientKind ?? 'auto'}`
	);
	void vscode.window.showInformationMessage(
		`Параметры запуска «${entry.name}» сохранены (версия: ${saved.platformVersion ?? 'Авто'}, клиент: ${saved.clientKind ?? 'auto'}).`
	);
}

async function setCredentialsCommand(
	provider: IbasesViewController,
	context: vscode.ExtensionContext | undefined,
	node: unknown
): Promise<void> {
	const item = ibaseItemFrom(node);
	const entry = item?.entry ?? (await resolveTargetEntry(node, 'Учётные данные ИБ'));
	if (!entry) {
		return;
	}
	const user = await vscode.window.showInputBox({
		title: `Пользователь ИБ «${entry.name}»`,
		prompt: 'Оставьте пустым для аутентификации ОС',
		value: item?.link?.ibUser ?? '',
	});
	if (user === undefined) {
		return;
	}
	const password = await vscode.window.showInputBox({
		title: `Пароль ИБ «${entry.name}»`,
		prompt: 'Сохраняется в SecretStorage (пусто — удалить пароль)',
		password: true,
		value: '',
	});
	if (password === undefined) {
		return;
	}

	if (context?.secrets) {
		if (password) {
			await storeInfobasePassword(context.secrets, entry.connect, password);
		} else {
			await deleteInfobasePassword(context.secrets, entry.connect);
		}
	}

	const projectRoot = currentRoot();
	if (projectRoot && item?.link) {
		await upsertInfobaseLink(projectRoot, {
			id: item.link.id,
			name: entry.name,
			connect: entry.connect,
			ibUser: user.trim() || undefined,
			infobaseId: entry.id,
			isDefault: item.link.isDefault,
			pinned: item.link.pinned,
			source: item.link.source,
		});
	}
	provider.refresh();
	void vscode.window.showInformationMessage(`Учётные данные ИБ «${entry.name}» обновлены (пароль в SecretStorage).`);
}

/**
 * Регистрирует команды списка информационных баз.
 */
export function registerIbasesCommands(
	provider: IbasesViewController,
	context?: vscode.ExtensionContext,
	treeView?: vscode.TreeView<unknown>
): vscode.Disposable[] {
	const updateFilterDescription = (): void => {
		if (!treeView) {
			return;
		}
		const q = provider.getFilter();
		treeView.description = q ? `фильтр: «${q}»` : undefined;
	};

	const projectSub = onDidChangeCurrentProject(() => {
		provider.refresh();
	});

	return [
		projectSub,
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.refresh', () => {
			provider.refresh();
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.open', () => showInfobaseList()),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.launchEnterprise', async (node: unknown) => {
			const entry = await resolveTargetEntry(node, 'Запустить 1С:Предприятие');
			if (entry) {
				await runInfobase(entry, 'ENTERPRISE', context);
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.launchDesigner', async (node: unknown) => {
			const entry = await resolveTargetEntry(node, 'Запустить Конфигуратор');
			if (entry) {
				await runInfobase(entry, 'DESIGNER', context);
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.openStartWindow', () => openStartWindow()),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.openEdtStart', () => openEdtStart()),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.filter', async () => {
			const query = await vscode.window.showInputBox({
				title: 'Фильтр информационных баз',
				prompt: 'Введите часть имени, строки подключения или папки (пусто — сбросить)',
				value: provider.getFilter(),
			});
			if (query === undefined) {
				return;
			}
			provider.setFilter(query);
			updateFilterDescription();
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.clearFilter', () => {
			provider.setFilter('');
			updateFilterDescription();
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.addEntry', (folder?: unknown) =>
			addEntryWizard(provider, folder)
		),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.editEntry', (node: unknown) =>
			editEntryWizard(provider, node)
		),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.deleteEntry', (node: unknown) =>
			deleteEntryCommand(provider, node)
		),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.moveFolder', (node: unknown) =>
			moveFolderCommand(provider, node)
		),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.linkToProject', async (node: unknown) => {
			const entry = await resolveTargetEntry(node, 'Привязать ИБ к проекту');
			if (!entry) {
				return;
			}
			const root = await pickWorkspaceProjectForIb();
			if (!root) {
				return;
			}
			try {
				await upsertInfobaseLink(root, {
					name: entry.name,
					connect: entry.connect,
					infobaseId: entry.id,
					isDefault: true,
					pinned: true,
					source: 'manual',
				});
				provider.refresh();
				void vscode.window.showInformationMessage(`ИБ «${entry.name}» привязана к проекту ${path.basename(root)}.`);
			} catch (err) {
				void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.unlinkFromProject', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const root = currentRoot();
			if (!item?.link || !root) {
				return;
			}
			await removeInfobaseLink(root, item.link.id);
			provider.refresh();
			void vscode.window.showInformationMessage(`Привязка ИБ «${item.entry.name}» снята.`);
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.pinEntry', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const entry = item?.entry ?? (await resolveTargetEntry(node, 'Закрепить ИБ'));
			const root = await pickWorkspaceProjectForIb();
			if (!entry || !root) {
				return;
			}
			try {
				await upsertInfobaseLink(root, {
					id: item?.link?.id,
					name: entry.name,
					connect: entry.connect,
					infobaseId: entry.id,
					pinned: true,
					source: item?.link?.source ?? 'manual',
				});
				provider.refresh();
			} catch (err) {
				void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.unpinEntry', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const root = currentRoot();
			if (!item?.link || !root) {
				return;
			}
			await togglePinnedInfobaseLink(root, item.link.id, false);
			provider.refresh();
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.setCredentials', (node: unknown) =>
			setCredentialsCommand(provider, context, node)
		),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.configureLaunch', (node: unknown) =>
			configureLaunchCommand(provider, context, node)
		),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.createProject', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const entry = item?.entry;
			try {
				await openInfobaseImportPanel({
					mode: 'configuration',
					entry: entry ? { ...entry, ibUser: item?.link?.ibUser } : undefined,
					context,
					onImportCompleted: () => provider.refresh(),
				});
			} catch (err) {
				void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.importExtensions', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const opts =
				!item && node && typeof node === 'object'
					? (node as {
							baseProjectSolutionRoot?: unknown;
							linkedInfobase?: { name?: unknown; connect?: unknown };
							entry?: InfobaseEntry & { ibUser?: string };
						})
					: undefined;
			const entry = item?.entry ?? opts?.entry;
			const baseProjectSolutionRoot =
				typeof opts?.baseProjectSolutionRoot === 'string' && opts.baseProjectSolutionRoot.trim()
					? opts.baseProjectSolutionRoot.trim()
					: undefined;
			const linkedInfobase =
				opts?.linkedInfobase &&
				(typeof opts.linkedInfobase.name === 'string' || typeof opts.linkedInfobase.connect === 'string')
					? {
							name: typeof opts.linkedInfobase.name === 'string' ? opts.linkedInfobase.name : undefined,
							connect: typeof opts.linkedInfobase.connect === 'string' ? opts.linkedInfobase.connect : undefined,
						}
					: undefined;
			try {
				await openInfobaseImportPanel({
					mode: 'extensions',
					entry: entry ? { ...entry, ibUser: item?.link?.ibUser ?? opts?.entry?.ibUser } : undefined,
					baseProjectSolutionRoot,
					linkedInfobase,
					context,
					onImportCompleted: () => provider.refresh(),
				});
			} catch (err) {
				void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.updateFromProject', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const argObj =
				node && typeof node === 'object' && !(node instanceof IbaseItem)
					? (node as { projectRoot?: unknown; link?: unknown })
					: undefined;
			const argProjectRoot =
				typeof argObj?.projectRoot === 'string' && argObj.projectRoot.trim()
					? argObj.projectRoot.trim()
					: undefined;
			const rawLink = argObj?.link as Partial<InfobaseLinkEntry> | undefined;
			const argLink =
				rawLink &&
				typeof rawLink.connect === 'string' &&
				rawLink.connect.trim() &&
				typeof rawLink.name === 'string' &&
				rawLink.name.trim()
					? (rawLink as InfobaseLinkEntry)
					: undefined;

			let resolvedLink: InfobaseLinkEntry | undefined = item?.link ?? argLink;
			let entry: (InfobaseEntry & { ibUser?: string }) | undefined = item?.entry;
			if (!entry && argLink) {
				entry = linkEntryToInfobaseLike(argLink);
			}
			if (!entry && argProjectRoot) {
				const linksFile = readInfobaseLinksSync(argProjectRoot);
				const defaultLink =
					(linksFile.defaultLinkId
						? linksFile.links.find((l) => l.id === linksFile.defaultLinkId)
						: undefined) ?? linksFile.links[0];
				if (defaultLink) {
					resolvedLink = defaultLink;
					entry = linkEntryToInfobaseLike(defaultLink);
				}
			}
			if (!entry) {
				entry = await resolveTargetEntry(item, 'Обновить ИБ из проекта');
			}
			if (!entry) {
				return;
			}
			const root = await pickWorkspaceProjectForIb(argProjectRoot);
			if (!root) {
				return;
			}
			try {
				await updateInfobaseFromProject(
					{ ...entry, ibUser: resolvedLink?.ibUser ?? entry.ibUser },
					root,
					context
				);
			} catch (err) {
				void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.dumpCf', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const entry = item?.entry ?? (await resolveTargetEntry(node, 'Выгрузить конфигурацию (.cf)'));
			if (!entry) {
				return;
			}
			try {
				await dumpConfigToFile({ ...entry, ibUser: item?.link?.ibUser }, context);
			} catch (err) {
				void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.loadCf', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const entry = item?.entry ?? (await resolveTargetEntry(node, 'Загрузить .cf / .cfe в ИБ'));
			if (!entry) {
				return;
			}
			try {
				await loadConfigFromFile({ ...entry, ibUser: item?.link?.ibUser }, context);
			} catch (err) {
				void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.dumpDt', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const entry = item?.entry ?? (await resolveTargetEntry(node, 'Выгрузить ИБ (.dt)'));
			if (!entry) {
				return;
			}
			try {
				await dumpInfobaseToDt({ ...entry, ibUser: item?.link?.ibUser }, context);
			} catch (err) {
				void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.restoreDt', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const entry = item?.entry ?? (await resolveTargetEntry(node, 'Восстановить ИБ из .dt'));
			if (!entry) {
				return;
			}
			try {
				await restoreInfobaseFromDt({ ...entry, ibUser: item?.link?.ibUser }, context);
			} catch (err) {
				void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.checkConfig', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const entry = item?.entry ?? (await resolveTargetEntry(node, 'Проверить конфигурацию ИБ'));
			if (!entry) {
				return;
			}
			try {
				await checkInfobaseConfig({ ...entry, ibUser: item?.link?.ibUser }, context);
			} catch (err) {
				void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.debugRdbg', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const entry = item?.entry ?? (await resolveTargetEntry(node, 'Отладка RDBG'));
			if (!entry) {
				return;
			}
			try {
				await launchInfobaseRdbgDebug(
					{ ...entry, ibUser: item?.link?.ibUser },
					currentRoot(),
					context
				);
			} catch (err) {
				void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.compareWithProject', async (node: unknown) => {
			const item = ibaseItemFrom(node);
			const entry = item?.entry ?? (await resolveTargetEntry(node, 'Сравнить ИБ с проектом'));
			if (!entry) {
				return;
			}
			try {
				await compareInfobaseWithProject({ ...entry, ibUser: item?.link?.ibUser }, currentRoot());
			} catch (err) {
				void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.copyConnectString', async (node: unknown) => {
			const entry = await resolveTargetEntry(node, 'Скопировать строку подключения');
			if (!entry) {
				return;
			}
			await vscode.env.clipboard.writeText(entry.connect);
			void vscode.window.showInformationMessage(`Строка подключения «${entry.name}» скопирована.`);
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.openInClusterStudio', async (node: unknown) => {
			const entry = await resolveTargetEntry(node, 'Открыть в консоли кластера');
			if (!entry) {
				return;
			}
			const target = extractServerTarget(entry.connect);
			await vscode.commands.executeCommand('1c-agy-tools.clusters.openStudio', {
				tab: 'infobases',
				hostHint: target.serverHost,
				infobaseName: target.infobaseRef || entry.name,
			});
		}),
	];
}
