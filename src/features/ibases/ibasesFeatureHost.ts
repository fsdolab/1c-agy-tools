/**
 * Хост модуля списка информационных баз: регистрация Studio-представления,
 * наблюдателя `ibases.v8i`, автосинхронизации `.env` и всех 30 команд `1c-agy-tools.infobaseList.*`.
 *
 * @module ibases/ibasesFeatureHost
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { projectPlatformRoots, projectPlatformVersion } from '../../shared/runtime/platformConfig';
import {
	infobaseConnectionString,
	listPlatformVersionsInRoots,
	PLATFORM_PATH_SETTING_TITLE,
	readInfobases,
	startupDirectory,
	type InfobaseEntry,
} from '../../shared/runtime/platformLocator';
import { logger } from '../../shared/runtime/structuredLogger';
import { currentRoot, onDidChangeCurrentProject } from '../../shared/workspace/activeProjectState';
import { ensureWorkspaceTrusted } from '../../shared/workspace/projectContextAdapter';
import { parseIbConnectionArgs } from '../repoSync/repoSyncCore';
import {
	configureInfobaseImportPanelProviders,
	openInfobaseImportPanel,
	type InfobaseImportPanelProviders,
} from './infobaseImportPanel';
import {
	assertSafeInfobaseOperation,
	deleteInfobasePassword,
	getInfobaseLaunchProfile,
	readInfobaseLinks,
	removeInfobaseLink,
	saveInfobaseLaunchProfile,
	storeInfobasePassword,
	syncDevInfobaseFromEnv,
	togglePinnedInfobaseLink,
	upsertInfobaseLink,
	type InfobaseClientKind,
	type InfobaseLinkEntry,
} from './infobaseLinksStore';
import { watchInfobaseList } from './infobaseListWatcher';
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
import { IBASES_VIEW_ID, IbasesStudioViewProvider } from './ibasesStudioView';
import {
	extractServerTarget,
	isInfobaseCommandNode,
	isInfobaseFolderCommandNode,
	type InfobaseCommandNode,
} from './ibasesStudioModel';
import {
	addInfobaseEntry,
	defaultPersonalV8iPath,
	deleteInfobaseEntry,
	executeCreateInfobase,
	moveInfobaseFolder,
	updateInfobaseEntry,
} from './infobaseV8iMutator';
import {
	CESTART_NOT_FOUND_MESSAGE,
	launchDirectPlatformClient,
	launchEdtStart,
	launchInfobase,
	launchStartWindow,
	shouldPassIbName,
	type CestartMode,
} from './platformLauncher';

const ibasesLog = logger.scope('ibases');

/** Контроллер обновления и фильтрации представления списка ИБ. */
export interface IbasesViewController {
	refresh(): void;
	getFilter(): string;
	setFilter(query: string): void;
}

const ENTERPRISE_BTN: vscode.QuickInputButton = {
	iconPath: new vscode.ThemeIcon('play'),
	tooltip: 'Предприятие',
};

const DESIGNER_BTN: vscode.QuickInputButton = {
	iconPath: new vscode.ThemeIcon('tools'),
	tooltip: 'Конфигуратор',
};

interface InfobasePickItem extends vscode.QuickPickItem {
	readonly entry: InfobaseEntry;
}

function tokenizeExtraArgs(raw: string): string[] {
	const result: string[] = [];
	const tokenPattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
	let match: RegExpExecArray | null;
	while ((match = tokenPattern.exec(raw)) !== null) {
		result.push(match[1] ?? match[2] ?? match[3]);
	}
	return result;
}

function extractNode(arg: unknown): InfobaseCommandNode | undefined {
	return isInfobaseCommandNode(arg) ? arg : undefined;
}

function extractEntry(arg: unknown): InfobaseEntry | undefined {
	return isInfobaseCommandNode(arg) ? arg.entry : undefined;
}

function buildInfobaseQuickItems(): InfobasePickItem[] {
	return readInfobases()
		.map((entry) => ({
			label: entry.name,
			description: infobaseConnectionString(entry.connect),
			detail: entry.folder === '/' ? undefined : entry.folder,
			buttons: [ENTERPRISE_BTN, DESIGNER_BTN],
			entry,
		}))
		.sort(
			(a, b) =>
				(a.detail ?? '').localeCompare(b.detail ?? '', 'ru') ||
				a.label.localeCompare(b.label, 'ru')
		);
}

async function pickTargetInfobase(arg: unknown, title: string): Promise<InfobaseEntry | undefined> {
	const direct = extractEntry(arg);
	if (direct) {
		return direct;
	}
	const items = buildInfobaseQuickItems();
	if (items.length === 0) {
		void vscode.window.showInformationMessage('В списке информационных баз 1С нет ни одной базы.');
		return undefined;
	}
	const chosen = await vscode.window.showQuickPick(items, {
		title,
		placeHolder: 'Выберите информационную базу',
		matchOnDescription: true,
		matchOnDetail: true,
	});
	return chosen?.entry;
}

async function notifyLaunchError(message: string): Promise<void> {
	ibasesLog.warn(message);
	if (message !== CESTART_NOT_FOUND_MESSAGE) {
		void vscode.window.showErrorMessage(message);
		return;
	}
	const action = await vscode.window.showErrorMessage(message, 'Настройки');
	if (action === 'Настройки') {
		await vscode.commands.executeCommand('workbench.action.openSettings', '1c-agy-tools.platform.path');
	}
}

async function startInfobaseClient(
	entry: InfobaseEntry,
	mode: CestartMode,
	context?: vscode.ExtensionContext
): Promise<void> {
	const projRoot = currentRoot();
	try {
		assertSafeInfobaseOperation(entry.connect, projRoot);
	} catch (error) {
		void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
		return;
	}

	const profile = getInfobaseLaunchProfile(entry, projRoot, context?.globalState);
	const hasDirectSettings = Boolean(
		profile.platformVersion ||
			(profile.clientKind && profile.clientKind !== 'auto') ||
			profile.extraArgs ||
			profile.ibUser
	);

	if (hasDirectSettings) {
		const binaryKind =
			mode === 'DESIGNER' ? '1cv8' : profile.clientKind === 'thick' ? '1cv8' : '1cv8c';
		const binPath = resolvePlatformBinaryForIb(
			binaryKind,
			entry.version,
			projRoot,
			profile.platformVersion
		);
		if (!binPath) {
			void vscode.window.showErrorMessage(
				`Не найден ${binaryKind}${profile.platformVersion ? ` версии ${profile.platformVersion}` : ''}. Укажите каталог установки в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
			);
			return;
		}
		const connArgs = parseIbConnectionArgs(entry.connect);
		if (connArgs.length === 0) {
			void vscode.window.showErrorMessage(`Не удалось разобрать строку подключения: ${entry.connect}`);
			return;
		}
		const cmdArgs = [mode, ...connArgs];
		if (profile.ibUser) {
			cmdArgs.push('/N', profile.ibUser);
		}
		if (profile.extraArgs) {
			cmdArgs.push(...tokenizeExtraArgs(profile.extraArgs));
		}
		launchDirectPlatformClient(binPath, cmdArgs);
		ibasesLog.info(`прямой запуск ${mode} «${entry.name}»: ${binPath} ${cmdArgs.join(' ')}`);
		return;
	}

	const outcome = launchInfobase(entry.name, mode, {
		roots: projectPlatformRoots(),
		connect: entry.connect,
		useIbName: shouldPassIbName(
			entry.name,
			readInfobases().map((item) => item.name)
		),
	});
	if (outcome.ok) {
		ibasesLog.info(`запуск ${mode} «${entry.name}»: ${outcome.binary} ${outcome.args.join(' ')}`);
		return;
	}
	await notifyLaunchError(outcome.message);
}

async function openPlatformStarter(): Promise<void> {
	const outcome = launchStartWindow({ roots: projectPlatformRoots() });
	if (outcome.ok) {
		ibasesLog.info(`окно запуска платформы: ${outcome.binary}`);
		return;
	}
	await notifyLaunchError(outcome.message);
}

async function openEdtLauncher(): Promise<void> {
	const outcome = await launchEdtStart();
	if (outcome.ok) {
		ibasesLog.info(`окно 1C:EDT Start: ${outcome.binary} ${outcome.args.join(' ')}`);
		return;
	}
	ibasesLog.warn(outcome.message);
	void vscode.window.showErrorMessage(outcome.message);
}

async function showInfobaseQuickPicker(context?: vscode.ExtensionContext): Promise<void> {
	const items = buildInfobaseQuickItems();
	if (items.length === 0) {
		void vscode.window.showInformationMessage('В списке информационных баз 1С нет ни одной базы.');
		return;
	}

	const qp = vscode.window.createQuickPick<InfobasePickItem>();
	qp.title = 'Информационные базы 1С';
	qp.placeholder = 'База для запуска';
	qp.matchOnDescription = true;
	qp.matchOnDetail = true;
	qp.items = items;

	await new Promise<void>((resolve) => {
		qp.onDidTriggerItemButton((event) => {
			qp.hide();
			const mode: CestartMode =
				event.button.tooltip === DESIGNER_BTN.tooltip ? 'DESIGNER' : 'ENTERPRISE';
			void startInfobaseClient(event.item.entry, mode, context);
		});
		qp.onDidAccept(() => {
			const selected = qp.selectedItems[0];
			qp.hide();
			if (selected) {
				void startInfobaseClient(selected.entry, 'ENTERPRISE', context);
			}
		});
		qp.onDidHide(() => {
			qp.dispose();
			resolve();
		});
		qp.show();
	});
}

async function runAddEntryWizard(provider: IbasesViewController, folderArg?: unknown): Promise<void> {
	const initialFolder = isInfobaseFolderCommandNode(folderArg) ? folderArg.folderPath : '/';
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
			validateInput: (val) => (!val.trim() ? 'Укажите имя базы' : undefined),
		})
	)?.trim();
	if (!name) {
		return;
	}

	let connect = '';
	if (kind.mode === 'file') {
		const dirPick = await vscode.window.showOpenDialog({
			title: 'Выберите каталог файловой информационной базы',
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: false,
		});
		if (!dirPick?.[0]) {
			return;
		}
		connect = `File="${dirPick[0].fsPath}";`;
	} else {
		const host = (
			await vscode.window.showInputBox({
				title: 'Сервер 1С:Предприятия',
				prompt: 'Имя или адрес сервера (например, 127.0.0.1 или srv-1c:1541)',
				value: '127.0.0.1',
				validateInput: (val) => (!val.trim() ? 'Укажите сервер' : undefined),
			})
		)?.trim();
		if (!host) {
			return;
		}
		const ref = (
			await vscode.window.showInputBox({
				title: 'Имя базы на сервере (Ref)',
				prompt: 'Идентификатор информационной базы в кластере',
				value: name,
				validateInput: (val) => (!val.trim() ? 'Укажите имя базы в кластере' : undefined),
			})
		)?.trim();
		if (!ref) {
			return;
		}
		connect = `Srvr="${host}";Ref="${ref}";`;
	}

	try {
		assertSafeInfobaseOperation(connect, currentRoot());
	} catch (error) {
		void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
		return;
	}

	const folder = (
		await vscode.window.showInputBox({
			title: 'Папка в списке баз',
			prompt: 'Например: / или /Разработка',
			value: initialFolder,
		})
	)?.trim();
	if (folder === undefined) {
		return;
	}

	if (kind.mode === 'file') {
		const modePick = await vscode.window.showQuickPick(
			[
				{ label: 'Только добавить запись в ibases.v8i', create: false },
				{ label: 'Создать новую пустую файловую ИБ (1cv8 CREATEINFOBASE) и добавить в список', create: true },
			],
			{ title: 'Создание файловой ИБ' }
		);
		if (!modePick) {
			return;
		}
		if (modePick.create) {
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
			const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-createib-'));
			const logFile = path.join(tempDir, 'createib.log');
			try {
				const res = await vscode.window.withProgress(
					{ location: vscode.ProgressLocation.Notification, title: `Создание ИБ «${name}»` },
					() =>
						executeCreateInfobase({
							binary1cv8: bin1cv8,
							connectionString: connect,
							outLogPath: logFile,
							projectRoot: currentRoot(),
						})
				);
				if (!res.ok) {
					void vscode.window.showErrorMessage(res.error ?? 'Ошибка создания ИБ.');
					return;
				}
			} finally {
				await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
			}
		}
	}

	try {
		addInfobaseEntry(defaultPersonalV8iPath(), { name, connect, folder: folder || '/' });
		provider.refresh();
		void vscode.window.showInformationMessage(`База «${name}» добавлена в ibases.v8i.`);
	} catch (error) {
		void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
	}
}

async function runEditEntryWizard(provider: IbasesViewController, node: unknown): Promise<void> {
	const item = extractNode(node);
	const entry = item?.entry ?? (await pickTargetInfobase(node, 'Изменить информационную базу'));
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
		validateInput: (val) => (!val.trim() ? 'Имя базы не может быть пустым' : undefined),
	});
	if (nextName === undefined) {
		return;
	}
	const nextConnect = await vscode.window.showInputBox({
		title: `Строка подключения (${nextName.trim()})`,
		prompt: 'Srvr="...";Ref="..."; или File="...";',
		value: entry.connect,
		validateInput: (val) => (!val.trim() ? 'Строка подключения не может быть пустой' : undefined),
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
	} catch (error) {
		void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
	}
}

async function runDeleteEntry(provider: IbasesViewController, node: unknown): Promise<void> {
	const item = extractNode(node);
	const entry = item?.entry ?? (await pickTargetInfobase(node, 'Удалить ИБ из списка'));
	if (!entry) {
		return;
	}
	if (item?.readOnly) {
		void vscode.window.showWarningMessage(
			`Запись «${entry.name}» принадлежит общему списку CommonInfoBases и доступна только для чтения.`
		);
		return;
	}
	const confirmed = await vscode.window.showWarningMessage(
		`Удалить информационную базу «${entry.name}» из списка ibases.v8i? (Сама база на диске/сервере удалена не будет.)`,
		{ modal: true },
		'Удалить'
	);
	if (confirmed !== 'Удалить') {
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
	} catch (error) {
		void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
	}
}

async function runMoveFolder(provider: IbasesViewController, node: unknown): Promise<void> {
	const item = extractNode(node);
	const entry = item?.entry ?? (await pickTargetInfobase(node, 'Переместить ИБ в папку'));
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
	} catch (error) {
		void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
	}
}

async function runConfigureLaunch(
	provider: IbasesViewController,
	context: vscode.ExtensionContext | undefined,
	node: unknown
): Promise<void> {
	const item = extractNode(node);
	const entry = item?.entry ?? (await pickTargetInfobase(node, 'Параметры запуска ИБ'));
	if (!entry) {
		return;
	}
	const projRoot = currentRoot();
	const currentProfile = getInfobaseLaunchProfile(entry, projRoot, context?.globalState);
	const versions = listPlatformVersionsInRoots(projectPlatformRoots(projRoot), '1cv8');
	const detectedVer = projectPlatformVersion(projRoot, { v8iVersion: entry.version });

	const versionChoices: Array<vscode.QuickPickItem & { value: string }> = [
		{
			label: 'Авто',
			description: detectedVer
				? `сейчас определится: ${detectedVer}`
				: 'из v8i / PROJECT.PMF / 1cestart.cfg / максимальная установленная',
			value: '',
		},
		...versions.map((ver) => ({
			label: ver,
			description: ver === currentProfile.platformVersion ? 'текущий выбор' : undefined,
			value: ver,
		})),
	];
	const versionPick = await vscode.window.showQuickPick(versionChoices, {
		title: `Параметры запуска «${entry.name}» — шаг 1/3: Версия платформы`,
		placeHolder: currentProfile.platformVersion
			? `Текущая: ${currentProfile.platformVersion}`
			: 'Выберите версию платформы или «Авто»',
	});
	if (!versionPick) {
		return;
	}

	const clientChoices: Array<vscode.QuickPickItem & { value: InfobaseClientKind }> = [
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
	const clientPick = await vscode.window.showQuickPick(clientChoices, {
		title: `Параметры запуска «${entry.name}» — шаг 2/3: Тип клиента`,
		placeHolder: `Текущий: ${currentProfile.clientKind ?? 'auto'}`,
	});
	if (!clientPick) {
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
			platformVersion: versionPick.value,
			clientKind: clientPick.value,
			ibUser: currentProfile.ibUser ?? item?.link?.ibUser,
			extraArgs,
		},
		projRoot,
		context?.globalState
	);
	provider.refresh();
	ibasesLog.info(
		`обновлены параметры запуска «${entry.name}»: version=${saved.platformVersion ?? 'auto'}, client=${saved.clientKind ?? 'auto'}`
	);
	void vscode.window.showInformationMessage(
		`Параметры запуска «${entry.name}» сохранены (версия: ${saved.platformVersion ?? 'Авто'}, клиент: ${saved.clientKind ?? 'auto'}).`
	);
}

async function runSetCredentials(
	provider: IbasesViewController,
	context: vscode.ExtensionContext | undefined,
	node: unknown
): Promise<void> {
	const item = extractNode(node);
	const entry = item?.entry ?? (await pickTargetInfobase(node, 'Учётные данные ИБ'));
	if (!entry) {
		return;
	}
	const ibUser = await vscode.window.showInputBox({
		title: `Пользователь ИБ «${entry.name}»`,
		prompt: 'Оставьте пустым для аутентификации ОС',
		value: item?.link?.ibUser ?? '',
	});
	if (ibUser === undefined) {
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

	const projRoot = currentRoot();
	if (projRoot && item?.link) {
		await upsertInfobaseLink(projRoot, {
			id: item.link.id,
			name: entry.name,
			connect: entry.connect,
			ibUser: ibUser.trim() || undefined,
			infobaseId: entry.id,
			isDefault: item.link.isDefault,
			pinned: item.link.pinned,
			source: item.link.source,
		});
	}
	provider.refresh();
	void vscode.window.showInformationMessage(`Учётные данные ИБ «${entry.name}» обновлены (пароль в SecretStorage).`);
}

function nonEmptyStr(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * Регистрирует все 30 команд списка информационных баз (`1c-agy-tools.infobaseList.*`).
 */
export function registerIbasesCommands(
	provider: IbasesViewController,
	context?: vscode.ExtensionContext,
	treeView?: vscode.TreeView<unknown>
): vscode.Disposable[] {
	const syncTreeFilter = (): void => {
		if (!treeView) {
			return;
		}
		const query = provider.getFilter();
		treeView.description = query ? `фильтр: «${query}»` : undefined;
	};

	const projectSub = onDidChangeCurrentProject(() => {
		provider.refresh();
	});

	return [
		projectSub,
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.refresh', () => {
			provider.refresh();
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.open', () => showInfobaseQuickPicker(context)),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.launchEnterprise', async (node: unknown) => {
			const entry = await pickTargetInfobase(node, 'Запустить 1С:Предприятие');
			if (entry) {
				await startInfobaseClient(entry, 'ENTERPRISE', context);
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.launchDesigner', async (node: unknown) => {
			const entry = await pickTargetInfobase(node, 'Запустить Конфигуратор');
			if (entry) {
				await startInfobaseClient(entry, 'DESIGNER', context);
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.openStartWindow', () => openPlatformStarter()),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.openEdtStart', () => openEdtLauncher()),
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
			syncTreeFilter();
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.clearFilter', () => {
			provider.setFilter('');
			syncTreeFilter();
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.addEntry', (folder?: unknown) =>
			runAddEntryWizard(provider, folder)
		),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.editEntry', (node: unknown) =>
			runEditEntryWizard(provider, node)
		),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.deleteEntry', (node: unknown) =>
			runDeleteEntry(provider, node)
		),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.moveFolder', (node: unknown) =>
			runMoveFolder(provider, node)
		),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.linkToProject', async (node: unknown) => {
			const entry = await pickTargetInfobase(node, 'Привязать ИБ к проекту');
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
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.unlinkFromProject', async (node: unknown) => {
			const item = extractNode(node);
			const root = currentRoot();
			if (!item?.link || !root) {
				return;
			}
			await removeInfobaseLink(root, item.link.id);
			provider.refresh();
			void vscode.window.showInformationMessage(`Привязка ИБ «${item.entry.name}» снята.`);
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.pinEntry', async (node: unknown) => {
			const item = extractNode(node);
			const entry = item?.entry ?? (await pickTargetInfobase(node, 'Закрепить ИБ'));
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
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.unpinEntry', async (node: unknown) => {
			const item = extractNode(node);
			const root = currentRoot();
			if (!item?.link || !root) {
				return;
			}
			await togglePinnedInfobaseLink(root, item.link.id, false);
			provider.refresh();
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.setCredentials', (node: unknown) =>
			runSetCredentials(provider, context, node)
		),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.configureLaunch', (node: unknown) =>
			runConfigureLaunch(provider, context, node)
		),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.createProject', async (node: unknown) => {
			const item = extractNode(node);
			const entry = item?.entry;
			try {
				await openInfobaseImportPanel({
					mode: 'configuration',
					entry: entry ? { ...entry, ibUser: item?.link?.ibUser } : undefined,
					context,
					onImportCompleted: () => provider.refresh(),
				});
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.importExtensions', async (node: unknown) => {
			const item = extractNode(node);
			const opts =
				!item && node && typeof node === 'object'
					? (node as {
							baseProjectSolutionRoot?: unknown;
							linkedInfobase?: { name?: unknown; connect?: unknown };
							entry?: InfobaseEntry & { ibUser?: string };
						})
					: undefined;
			const entry = item?.entry ?? opts?.entry;
			const baseProjectSolutionRoot = nonEmptyStr(opts?.baseProjectSolutionRoot);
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
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.updateFromProject', async (node: unknown) => {
			const item = extractNode(node);
			const argObj =
				!item && node && typeof node === 'object'
					? (node as { projectRoot?: unknown; link?: unknown })
					: undefined;
			const argProjectRoot = nonEmptyStr(argObj?.projectRoot);
			const rawLink = argObj?.link as Partial<InfobaseLinkEntry> | undefined;
			const argLink =
				rawLink && nonEmptyStr(rawLink.connect) && nonEmptyStr(rawLink.name)
					? (rawLink as InfobaseLinkEntry)
					: undefined;

			let resolvedLink: InfobaseLinkEntry | undefined = item?.link ?? argLink;
			let entry: (InfobaseEntry & { ibUser?: string }) | undefined = item?.entry;
			if (!entry && argLink) {
				entry = linkEntryToInfobaseLike(argLink);
			}
			if (!entry && argProjectRoot) {
				const linksFile = await readInfobaseLinks(argProjectRoot);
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
				entry = await pickTargetInfobase(item, 'Обновить ИБ из проекта');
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
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.dumpCf', async (node: unknown) => {
			const item = extractNode(node);
			const entry = item?.entry ?? (await pickTargetInfobase(node, 'Выгрузить конфигурацию (.cf)'));
			if (!entry) {
				return;
			}
			try {
				await dumpConfigToFile({ ...entry, ibUser: item?.link?.ibUser }, context);
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.loadCf', async (node: unknown) => {
			const item = extractNode(node);
			const entry = item?.entry ?? (await pickTargetInfobase(node, 'Загрузить .cf / .cfe в ИБ'));
			if (!entry) {
				return;
			}
			try {
				await loadConfigFromFile({ ...entry, ibUser: item?.link?.ibUser }, context);
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.dumpDt', async (node: unknown) => {
			const item = extractNode(node);
			const entry = item?.entry ?? (await pickTargetInfobase(node, 'Выгрузить ИБ (.dt)'));
			if (!entry) {
				return;
			}
			try {
				await dumpInfobaseToDt({ ...entry, ibUser: item?.link?.ibUser }, context);
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.restoreDt', async (node: unknown) => {
			const item = extractNode(node);
			const entry = item?.entry ?? (await pickTargetInfobase(node, 'Восстановить ИБ из .dt'));
			if (!entry) {
				return;
			}
			try {
				await restoreInfobaseFromDt({ ...entry, ibUser: item?.link?.ibUser }, context);
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.checkConfig', async (node: unknown) => {
			const item = extractNode(node);
			const entry = item?.entry ?? (await pickTargetInfobase(node, 'Проверить конфигурацию ИБ'));
			if (!entry) {
				return;
			}
			try {
				await checkInfobaseConfig({ ...entry, ibUser: item?.link?.ibUser }, context);
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.debugRdbg', async (node: unknown) => {
			const item = extractNode(node);
			const entry = item?.entry ?? (await pickTargetInfobase(node, 'Отладка RDBG'));
			if (!entry) {
				return;
			}
			try {
				await launchInfobaseRdbgDebug(
					{ ...entry, ibUser: item?.link?.ibUser },
					currentRoot(),
					context
				);
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.compareWithProject', async (node: unknown) => {
			const item = extractNode(node);
			const entry = item?.entry ?? (await pickTargetInfobase(node, 'Сравнить ИБ с проектом'));
			if (!entry) {
				return;
			}
			try {
				await compareInfobaseWithProject({ ...entry, ibUser: item?.link?.ibUser }, currentRoot());
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.copyConnectString', async (node: unknown) => {
			const entry = await pickTargetInfobase(node, 'Скопировать строку подключения');
			if (!entry) {
				return;
			}
			await vscode.env.clipboard.writeText(entry.connect);
			void vscode.window.showInformationMessage(`Строка подключения «${entry.name}» скопирована.`);
		}),
		vscode.commands.registerCommand('1c-agy-tools.infobaseList.openInClusterStudio', async (node: unknown) => {
			const entry = await pickTargetInfobase(node, 'Открыть в консоли кластера');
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

/**
 * Регистрирует панель списка информационных баз в «1С: Администрирование» и все команды списка.
 */
export function registerIbasesFeature(
	context?: vscode.ExtensionContext,
	panelProviders?: InfobaseImportPanelProviders
): vscode.Disposable[] {
	if (panelProviders) {
		configureInfobaseImportPanelProviders(panelProviders);
	}
	const extensionUri = context?.extensionUri ?? vscode.Uri.file('.');
	const provider = new IbasesStudioViewProvider(extensionUri);
	const viewRegistration = vscode.window.registerWebviewViewProvider(IBASES_VIEW_ID, provider, {
		webviewOptions: { retainContextWhenHidden: true },
	});
	const listWatcher = watchInfobaseList(() => provider.refresh(), startupDirectory());

	const syncActiveProjectEnv = (): void => {
		const root = currentRoot();
		if (!root) {
			return;
		}
		void syncDevInfobaseFromEnv(root, context?.secrets)
			.then(() => {
				provider.refresh();
			})
			.catch((error) => {
				ibasesLog.warn(
					`ошибка автодетекта ИБ из .env: ${error instanceof Error ? error.message : String(error)}`
				);
			});
	};

	const projectSubscription = onDidChangeCurrentProject(() => {
		syncActiveProjectEnv();
	});
	syncActiveProjectEnv();

	ibasesLog.info('список информационных баз (Studio) готов');
	return [
		viewRegistration,
		listWatcher,
		projectSubscription,
		provider,
		...registerIbasesCommands(provider, context),
	];
}
