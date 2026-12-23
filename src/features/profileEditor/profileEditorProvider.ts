/**
 * Studio-редактор профилей проекта и привязок информационных баз
 * (`.agt/infobase-links.json` + безопасный построчный редактор `.env`).
 *
 * - Зарегистрирован как `CustomTextEditorProvider` (`1c-agy-tools.profileEditor`)
 *   для `**\/.agt/infobase-links.json`.
 * - Пароли привязок ИБ хранятся строго в `vscode.SecretStorage` (`infobaseSecretKey(id)`).
 * - Секретные переменные `.env` (`/PASSWORD|PWD|SECRET|TOKEN|KEY|PASS/i`) маскируются
 *   и редактируются только в режиме write-only через `showInputBox({ password: true })`
 *   без отправки открытых значений в Webview и без записи в логи.
 * - Ключи `SYNC_IB_*` и любая привязка/подключение к `DEMOAI27-STR` (`*-STR`) жёстко заблокированы.
 *
 * @module profileEditorProvider
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { inCurrentProject } from '../../commands/projectScope';
import {
	agyUiCssUri,
	agyUiThemeHtmlAttrs,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import { showWorkspaceRequired } from '../../shared/configurationWriteTarget';
import { infobaseSecretKey, type InfobaseLinkEntry, type InfobaseLinksFile } from '../../shared/infobaseLinksContract';
import { readInfobases, type InfobaseEntry } from '../../shared/infobaseList';
import { logger } from '../../shared/logger';
import { listPlatformVersionsInRoots } from '../../shared/platformBinary';
import { projectPlatformRoots } from '../../shared/platformSettings';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { infobaseLinksFilePath } from '../../shared/projectStateDir';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/webviewTemplate';
import { currentRoot } from '../../shared/workspaceProjects';
import { CHROME_LABELS } from '../editors/webviewChrome';
import {
	assertSafeInfobaseOperation,
	deleteInfobasePassword,
	resolveInfobasePassword,
} from '../ibases/infobaseLinksStore';
import { maskSecrets } from '../repoSync/repoSyncCore';
import {
	appendGitignoreRuleIfMissing,
	EMPTY_INFOBASE_LINKS_SCAFFOLD,
	isBlockedDotEnvKey,
	isSecretDotEnvKey,
	isValidDotEnvKey,
	parseDotEnvEntries,
	parseInfobaseLinksDocument,
	removeInfobaseLinkFromModel,
	serializeInfobaseLinksDocument,
	setDefaultInfobaseLinkInModel,
	togglePinnedInfobaseLinkInModel,
	updateDotEnvPreservingLines,
	upsertInfobaseLinkInModel,
	type DotEnvEntryDto,
	type DotEnvPatchOperation,
	type UpsertInfobaseLinkDraft,
} from './profileEditorCore';

const log = logger.scope('profileEditor');

export const PROFILE_EDITOR_VIEW_TYPE = '1c-agy-tools.profileEditor';
export const OPEN_PROFILE_EDITOR_COMMAND = '1c-agy-tools.env.openProfileEditor';

const STARTER_DOTENV_CONTENT = [
	'# Переменные окружения проекта 1С:EDT (секреты не коммитьте в Git)',
	'# EDT_PROJECT_SRC=./cfg',
	'# EDT_OUTPUT_DIR=./docs/metadata',
	'# PROJECT_PREFIX=app_',
	'# DEV_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMOAI27";',
	'# DEV_IB_USER=',
	'# DEV_IB_PASSWORD=',
	'',
].join('\n');

interface InfobaseLinkViewDto extends InfobaseLinkEntry {
	readonly hasPassword: boolean;
	readonly secretKeyId: string;
}

interface DotEnvFileState {
	readonly exists: boolean;
	readonly fileName: string;
	readonly entries: readonly DotEnvEntryDto[];
	readonly gitIgnored?: boolean;
	readonly error?: string;
}

interface ProfileEditorState {
	readonly fileName: string;
	readonly projectRoot: string;
	readonly parseError?: string;
	readonly defaultLinkId?: string;
	readonly links: readonly InfobaseLinkViewDto[];
	readonly platformVersions: readonly string[];
	readonly activeEnvironmentId?: string;
	readonly envFiles: readonly string[];
	readonly dotEnv: DotEnvFileState;
}

type WebviewMessage =
	| { type: 'ready' }
	| { type: 'refresh' }
	| { type: 'openJson' }
	| { type: 'openDotEnvText' }
	| { type: 'upsertLink'; draft: UpsertInfobaseLinkDraft }
	| { type: 'removeLink'; linkId: string }
	| { type: 'setDefaultLink'; linkId: string }
	| { type: 'togglePinnedLink'; linkId: string; pinned?: boolean }
	| { type: 'pickFromV8i'; targetLinkId?: string }
	| { type: 'setLinkPassword'; linkId: string }
	| { type: 'clearLinkPassword'; linkId: string }
	| { type: 'createDotEnv' }
	| { type: 'setEnvValue'; key: string; value: string }
	| { type: 'setEnvSecret'; key: string }
	| { type: 'addEnvSecret'; key: string }
	| { type: 'clearEnvSecret'; key: string }
	| { type: 'deleteEnvKey'; key: string }
	| { type: 'addEnvToGitignore' };

function projectRootOf(document: vscode.TextDocument): string {
	const fileDir = path.dirname(document.uri.fsPath);
	if (path.basename(fileDir).toLowerCase() === '.agt') {
		return path.dirname(fileDir);
	}
	return currentRoot() ?? fileDir;
}

function checkGitIgnored(workspaceRoot: string, relPath: string): Promise<boolean | undefined> {
	return new Promise((resolve) => {
		const child = spawn('git', ['check-ignore', '-q', '--', relPath], {
			cwd: workspaceRoot,
			windowsHide: true,
		});
		child.on('error', () => resolve(undefined));
		child.on('close', (code) => {
			resolve(code === 0 ? true : code === 1 ? false : undefined);
		});
	});
}

async function applyFullDocumentText(document: vscode.TextDocument, nextText: string): Promise<void> {
	if (nextText === document.getText()) {
		return;
	}
	const edit = new vscode.WorkspaceEdit();
	const lastLine = Math.max(0, document.lineCount - 1);
	const lastChar = document.lineAt(lastLine).text.length;
	edit.replace(document.uri, new vscode.Range(0, 0, lastLine, lastChar), nextText);
	await vscode.workspace.applyEdit(edit);
	await document.save();
}

async function writeTextFileAtomic(targetPath: string, content: string): Promise<void> {
	await fs.mkdir(path.dirname(targetPath), { recursive: true });
	const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
	try {
		await fs.writeFile(tmpPath, content, 'utf8');
		await fs.rename(tmpPath, targetPath);
	} catch (err) {
		try {
			await fs.rm(tmpPath, { force: true });
		} catch {
			// ignore cleanup error
		}
		throw err;
	}
}

export async function openProfileEditor(target?: vscode.Uri): Promise<void> {
	if (target instanceof vscode.Uri) {
		await vscode.commands.executeCommand('vscode.openWith', target, PROFILE_EDITOR_VIEW_TYPE);
		return;
	}

	const workspaceRoot = ProjectRuntimeContext.getInstance().getWorkspaceRoot() ?? currentRoot();
	if (!workspaceRoot) {
		showWorkspaceRequired();
		return;
	}

	const targetPath = infobaseLinksFilePath(workspaceRoot);
	if (!fssync.existsSync(targetPath)) {
		await writeTextFileAtomic(targetPath, EMPTY_INFOBASE_LINKS_SCAFFOLD);
	}
	await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(targetPath), PROFILE_EDITOR_VIEW_TYPE);
}

export function registerProfileEditorFeature(context: vscode.ExtensionContext): vscode.Disposable[] {
	return [
		vscode.window.registerCustomEditorProvider(
			PROFILE_EDITOR_VIEW_TYPE,
			new ProfileEditorProvider(context),
			{
				webviewOptions: { retainContextWhenHidden: true },
				supportsMultipleEditorsPerDocument: false,
			}
		),
		vscode.commands.registerCommand(
			'1c-agy-tools.env.openProfileEditor',
			inCurrentProject(async (target?: vscode.Uri) => {
				await openProfileEditor(target);
			})
		),
	];
}

export class ProfileEditorProvider implements vscode.CustomTextEditorProvider {
	constructor(private readonly context: vscode.ExtensionContext) {}

	public static register(context: vscode.ExtensionContext): vscode.Disposable {
		return vscode.Disposable.from(...registerProfileEditorFeature(context));
	}

	public async resolveCustomTextEditor(
		document: vscode.TextDocument,
		webviewPanel: vscode.WebviewPanel
	): Promise<void> {
		webviewPanel.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview')],
		};
		webviewPanel.webview.html = await buildHtml(webviewPanel.webview, this.context.extensionUri);

		const projectRoot = projectRootOf(document);
		const runtime = ProjectRuntimeContext.getInstance(this.context);

		const postTheme = (uiTheme = readAgyUiThemeConfig()): void => {
			void webviewPanel.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		};

		const postModel = async (): Promise<void> => {
			const model = await this.buildModel(document, projectRoot);
			void webviewPanel.webview.postMessage({ type: 'model', model });
		};

		const postNotice = (kind: 'ok' | 'error', scope: 'links' | 'dotenv', message: string): void => {
			void webviewPanel.webview.postMessage({ type: 'notice', kind, scope, message });
		};

		const fsWatcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(projectRoot, '{.env,.env.*,.gitignore}')
		);

		const subscriptions: vscode.Disposable[] = [
			vscode.workspace.onDidChangeTextDocument((event) => {
				if (event.document.uri.toString() === document.uri.toString()) {
					void postModel();
				}
			}),
			onDidChangeAnyTheme((uiTheme) => postTheme(uiTheme)),
			runtime.onDidChangeRuntimeState(() => void postModel()),
			fsWatcher,
			fsWatcher.onDidCreate(() => void postModel()),
			fsWatcher.onDidChange(() => void postModel()),
			fsWatcher.onDidDelete(() => void postModel()),
		];

		webviewPanel.onDidDispose(() => {
			for (const sub of subscriptions) {
				sub.dispose();
			}
		});

		webviewPanel.webview.onDidReceiveMessage(async (message: WebviewMessage) => {
			try {
				switch (message.type) {
					case 'ready':
						postTheme();
						await postModel();
						return;
					case 'refresh':
						await postModel();
						return;
					case 'openJson':
						await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
						return;
					case 'openDotEnvText': {
						const envPath = path.join(projectRoot, '.env');
						if (!fssync.existsSync(envPath)) {
							postNotice('error', 'dotenv', 'Файл .env ещё не создан.');
							return;
						}
						await vscode.window.showTextDocument(vscode.Uri.file(envPath));
						return;
					}
					case 'upsertLink':
						await this.handleUpsertLink(document, projectRoot, message.draft);
						postNotice('ok', 'links', `Привязка «${message.draft.name.trim()}» сохранена.`);
						await postModel();
						return;
					case 'removeLink':
						await this.handleRemoveLink(document, message.linkId);
						postNotice('ok', 'links', 'Привязка ИБ удалена.');
						await postModel();
						return;
					case 'setDefaultLink':
						await this.handleSetDefaultLink(document, message.linkId);
						postNotice('ok', 'links', 'Основная ИБ проекта обновлена.');
						await postModel();
						return;
					case 'togglePinnedLink':
						await this.handleTogglePinnedLink(document, message.linkId, message.pinned);
						await postModel();
						return;
					case 'pickFromV8i': {
						const picked = await this.pickInfobaseFromV8i(projectRoot);
						if (!picked) {
							return;
						}
						if (message.targetLinkId) {
							void webviewPanel.webview.postMessage({
								type: 'v8iPicked',
								targetLinkId: message.targetLinkId,
								entry: {
									name: picked.name,
									connect: picked.connect,
									infobaseId: picked.id,
									platformVersion: picked.version,
								},
							});
						} else {
							await this.handleUpsertLink(document, projectRoot, {
								name: picked.name,
								connect: picked.connect,
								infobaseId: picked.id,
								platformVersion: picked.version,
								pinned: true,
								source: 'wizard',
							});
							postNotice('ok', 'links', `Добавлена ИБ «${picked.name}» из ibases.v8i.`);
							await postModel();
						}
						return;
					}
					case 'setLinkPassword':
						await this.handleSetLinkPassword(document, message.linkId, postNotice);
						await postModel();
						return;
					case 'clearLinkPassword':
						await this.handleClearLinkPassword(document, message.linkId, postNotice);
						await postModel();
						return;
					case 'createDotEnv':
						await this.handleCreateDotEnv(projectRoot);
						postNotice('ok', 'dotenv', 'Создан файл .env в корне проекта.');
						await postModel();
						return;
					case 'setEnvValue':
						await this.handleSetEnvValue(projectRoot, message.key, message.value);
						postNotice('ok', 'dotenv', `Переменная ${message.key.trim()} сохранена в .env.`);
						await postModel();
						return;
					case 'setEnvSecret':
					case 'addEnvSecret':
						await this.handleSetEnvSecretPrompt(projectRoot, message.key, postNotice);
						await postModel();
						return;
					case 'clearEnvSecret':
						await this.handlePatchDotEnv(
							projectRoot,
							[{ type: 'set', key: message.key, value: '' }],
							[]
						);
						postNotice('ok', 'dotenv', `Значение секрета ${message.key.trim()} очищено.`);
						await postModel();
						return;
					case 'deleteEnvKey':
						await this.handlePatchDotEnv(
							projectRoot,
							[{ type: 'delete', key: message.key }],
							[]
						);
						postNotice('ok', 'dotenv', `Переменная ${message.key.trim()} удалена из .env.`);
						await postModel();
						return;
					case 'addEnvToGitignore': {
						const added = await this.handleAddEnvToGitignore(projectRoot);
						postNotice(
							'ok',
							'dotenv',
							added ? 'Правило .env добавлено в .gitignore.' : '.env уже присутствует в .gitignore.'
						);
						await postModel();
						return;
					}
				}
			} catch (err) {
				const safeMsg = maskSecrets(err instanceof Error ? err.message : String(err), []);
				const scope: 'links' | 'dotenv' =
					message.type === 'createDotEnv' ||
					message.type === 'setEnvValue' ||
					message.type === 'setEnvSecret' ||
					message.type === 'addEnvSecret' ||
					message.type === 'clearEnvSecret' ||
					message.type === 'deleteEnvKey' ||
					message.type === 'addEnvToGitignore' ||
					message.type === 'openDotEnvText'
						? 'dotenv'
						: 'links';
				log.warn(`Ошибка операции ${message.type}: ${safeMsg}`);
				postNotice('error', scope, safeMsg);
				void vscode.window.showErrorMessage(safeMsg);
			}
		});

		postTheme();
		await postModel();
	}

	private readDocumentModel(document: vscode.TextDocument): {
		file: InfobaseLinksFile;
		parseError?: string;
	} {
		const parsed = parseInfobaseLinksDocument(document.getText());
		if (!parsed.ok) {
			return { file: { version: 1, links: [] }, parseError: parsed.error };
		}
		return { file: parsed.file };
	}

	private async buildModel(
		document: vscode.TextDocument,
		projectRoot: string
	): Promise<ProfileEditorState> {
		const fileName = path.basename(document.uri.fsPath) || 'infobase-links.json';
		const { file, parseError } = this.readDocumentModel(document);

		const links: InfobaseLinkViewDto[] = await Promise.all(
			file.links.map(async (entry): Promise<InfobaseLinkViewDto> => {
				const pwd = await resolveInfobasePassword(this.context.secrets, entry);
				return {
					...entry,
					hasPassword: pwd !== undefined && pwd.length > 0,
					secretKeyId: infobaseSecretKey(entry.id),
				};
			})
		);

		const platformVersions = listPlatformVersionsInRoots(projectPlatformRoots(projectRoot), '1cv8');
		const runtime = ProjectRuntimeContext.getInstance(this.context);
		const summary = runtime.runWithProjectRoot(projectRoot, () => runtime.launchSummary());

		const dotEnv = await this.readDotEnvState(projectRoot);

		return {
			fileName,
			projectRoot,
			...(parseError ? { parseError } : {}),
			...(file.defaultLinkId ? { defaultLinkId: file.defaultLinkId } : {}),
			links,
			platformVersions,
			...(summary.envId ? { activeEnvironmentId: summary.envId } : {}),
			envFiles: summary.envFiles,
			dotEnv,
		};
	}

	private async readDotEnvState(projectRoot: string): Promise<DotEnvFileState> {
		const envPath = path.join(projectRoot, '.env');
		const exists = fssync.existsSync(envPath);
		const gitIgnored = exists ? await checkGitIgnored(projectRoot, '.env') : undefined;

		if (!exists) {
			return {
				exists: false,
				fileName: '.env',
				entries: [],
				...(gitIgnored !== undefined ? { gitIgnored } : {}),
			};
		}

		try {
			const raw = await fs.readFile(envPath, 'utf8');
			const parsed = parseDotEnvEntries(raw);
			return {
				exists: true,
				fileName: '.env',
				entries: parsed.entries,
				...(gitIgnored !== undefined ? { gitIgnored } : {}),
			};
		} catch (err) {
			return {
				exists: true,
				fileName: '.env',
				entries: [],
				...(gitIgnored !== undefined ? { gitIgnored } : {}),
				error: `Не удалось прочитать .env: ${err instanceof Error ? err.message : String(err)}`,
			};
		}
	}

	private async handleUpsertLink(
		document: vscode.TextDocument,
		projectRoot: string,
		draft: UpsertInfobaseLinkDraft
	): Promise<void> {
		const { file, parseError } = this.readDocumentModel(document);
		if (parseError) {
			throw new Error(parseError);
		}
		const nextFile = upsertInfobaseLinkInModel(file, draft, { projectRoot });
		await applyFullDocumentText(document, serializeInfobaseLinksDocument(nextFile));
		ProjectRuntimeContext.getInstance(this.context).notifyRuntimeStateChanged();
	}

	private async handleRemoveLink(document: vscode.TextDocument, linkId: string): Promise<void> {
		const { file, parseError } = this.readDocumentModel(document);
		if (parseError) {
			throw new Error(parseError);
		}
		const removed = file.links.find((entry) => entry.id === linkId);
		const nextFile = removeInfobaseLinkFromModel(file, linkId);
		await applyFullDocumentText(document, serializeInfobaseLinksDocument(nextFile));
		if (removed) {
			await this.clearAllPasswordKeysForEntry(removed);
		}
		ProjectRuntimeContext.getInstance(this.context).notifyRuntimeStateChanged();
	}

	private async handleSetDefaultLink(document: vscode.TextDocument, linkId: string): Promise<void> {
		const { file, parseError } = this.readDocumentModel(document);
		if (parseError) {
			throw new Error(parseError);
		}
		const nextFile = setDefaultInfobaseLinkInModel(file, linkId);
		await applyFullDocumentText(document, serializeInfobaseLinksDocument(nextFile));
		ProjectRuntimeContext.getInstance(this.context).notifyRuntimeStateChanged();
	}

	private async handleTogglePinnedLink(
		document: vscode.TextDocument,
		linkId: string,
		pinned?: boolean
	): Promise<void> {
		const { file, parseError } = this.readDocumentModel(document);
		if (parseError) {
			throw new Error(parseError);
		}
		const nextFile = togglePinnedInfobaseLinkInModel(file, linkId, pinned);
		await applyFullDocumentText(document, serializeInfobaseLinksDocument(nextFile));
		ProjectRuntimeContext.getInstance(this.context).notifyRuntimeStateChanged();
	}

	private async pickInfobaseFromV8i(projectRoot: string): Promise<InfobaseEntry | undefined> {
		const entries = readInfobases();
		const safeEntries: InfobaseEntry[] = [];
		let blockedCount = 0;

		for (const entry of entries) {
			try {
				assertSafeInfobaseOperation(entry.connect, projectRoot);
				safeEntries.push(entry);
			} catch {
				blockedCount++;
			}
		}

		if (safeEntries.length === 0) {
			void vscode.window.showInformationMessage(
				blockedCount > 0
					? 'В списке ibases.v8i не найдено безопасных ИБ (сервисные базы *-STR скрыты).'
					: 'Список информационных баз ibases.v8i пуст.'
			);
			return undefined;
		}

		const picked = await vscode.window.showQuickPick(
			safeEntries.map((entry) => ({
				label: entry.name,
				description: entry.connect,
				detail: [entry.folder !== '/' ? entry.folder : undefined, entry.version ? `Платформа ${entry.version}` : undefined]
					.filter(Boolean)
					.join(' · ') || undefined,
				entry,
			})),
			{
				title: 'Выбор информационной базы из ibases.v8i',
				placeHolder: 'Поиск по имени или строке подключения…',
				matchOnDescription: true,
				matchOnDetail: true,
				ignoreFocusOut: true,
			}
		);

		if (!picked) {
			return undefined;
		}

		assertSafeInfobaseOperation(picked.entry.connect, projectRoot);
		return picked.entry;
	}

	private async handleSetLinkPassword(
		document: vscode.TextDocument,
		linkId: string,
		postNotice: (kind: 'ok' | 'error', scope: 'links' | 'dotenv', message: string) => void
	): Promise<void> {
		const { file } = this.readDocumentModel(document);
		const entry = file.links.find((item) => item.id === linkId);
		if (!entry) {
			throw new Error('Привязка ИБ не найдена. Сохраните новую привязку перед заданием пароля.');
		}

		const pwd = await vscode.window.showInputBox({
			title: `Пароль для «${entry.name}»`,
			prompt: 'Пароль сохраняется в зашифрованном VS Code SecretStorage (не попадает в .agt/infobase-links.json). Пустое значение очищает пароль.',
			password: true,
			ignoreFocusOut: true,
		});
		if (pwd === undefined) {
			return;
		}

		if (pwd === '') {
			await this.clearAllPasswordKeysForEntry(entry);
			postNotice('ok', 'links', `Пароль для «${entry.name}» удалён из SecretStorage.`);
			return;
		}

		await this.context.secrets.store(infobaseSecretKey(entry.id), pwd);
		// Очищаем устаревший дублирующий ключ по connect, чтобы resolveInfobasePassword брал актуальный по id
		if (entry.connect.trim() !== entry.id.trim()) {
			await deleteInfobasePassword(this.context.secrets, entry.connect);
		}
		postNotice('ok', 'links', `Пароль для «${entry.name}» сохранён в SecretStorage.`);
	}

	private async handleClearLinkPassword(
		document: vscode.TextDocument,
		linkId: string,
		postNotice: (kind: 'ok' | 'error', scope: 'links' | 'dotenv', message: string) => void
	): Promise<void> {
		const { file } = this.readDocumentModel(document);
		const entry = file.links.find((item) => item.id === linkId);
		if (!entry) {
			return;
		}
		await this.clearAllPasswordKeysForEntry(entry);
		postNotice('ok', 'links', `Пароль для «${entry.name}» удалён из SecretStorage.`);
	}

	private async clearAllPasswordKeysForEntry(entry: InfobaseLinkEntry): Promise<void> {
		await deleteInfobasePassword(this.context.secrets, entry.id);
		if (entry.infobaseId) {
			await deleteInfobasePassword(this.context.secrets, entry.infobaseId);
		}
		if (entry.connect) {
			await deleteInfobasePassword(this.context.secrets, entry.connect);
		}
	}

	private async handleCreateDotEnv(projectRoot: string): Promise<void> {
		const envPath = path.join(projectRoot, '.env');
		if (!fssync.existsSync(envPath)) {
			await writeTextFileAtomic(envPath, STARTER_DOTENV_CONTENT);
		}
		ProjectRuntimeContext.getInstance(this.context).notifyRuntimeStateChanged();
	}

	private async handleSetEnvValue(projectRoot: string, rawKey: string, value: string): Promise<void> {
		const key = rawKey.trim();
		if (!isValidDotEnvKey(key)) {
			throw new Error(`Недопустимое имя переменной .env: «${rawKey}».`);
		}
		if (isBlockedDotEnvKey(key)) {
			throw new Error(`Редактирование переменной «${key}» заблокировано (контур SYNC_IB_*).`);
		}
		if (isSecretDotEnvKey(key)) {
			throw new Error(
				`Переменная «${key}» является секретной — используйте защищённый ввод «Задать…» (write-only).`
			);
		}
		await this.handlePatchDotEnv(projectRoot, [{ type: 'set', key, value }], []);
	}

	private async handleSetEnvSecretPrompt(
		projectRoot: string,
		rawKey: string,
		postNotice: (kind: 'ok' | 'error', scope: 'links' | 'dotenv', message: string) => void
	): Promise<void> {
		const key = rawKey.trim();
		if (!isValidDotEnvKey(key)) {
			throw new Error(`Недопустимое имя переменной .env: «${rawKey}».`);
		}
		if (isBlockedDotEnvKey(key)) {
			throw new Error(`Редактирование переменной «${key}» заблокировано (контур SYNC_IB_*).`);
		}
		const secretValue = await vscode.window.showInputBox({
			title: `Задать секрет ${key}`,
			prompt: 'Значение будет записано в .env в режиме write-only и никогда не отображается в интерфейсе.',
			password: true,
			ignoreFocusOut: true,
		});
		if (secretValue === undefined) {
			return;
		}
		await this.handlePatchDotEnv(
			projectRoot,
			[{ type: 'set', key, value: secretValue }],
			secretValue ? [secretValue] : []
		);
		postNotice(
			'ok',
			'dotenv',
			secretValue
				? `Секрет ${key} сохранён в .env (скрыто).`
				: `Значение секрета ${key} очищено в .env.`
		);
	}

	private async handlePatchDotEnv(
		projectRoot: string,
		operations: readonly DotEnvPatchOperation[],
		secretsToMask: readonly string[]
	): Promise<void> {
		const envPath = path.join(projectRoot, '.env');
		let currentText = '';
		if (fssync.existsSync(envPath)) {
			currentText = await fs.readFile(envPath, 'utf8');
		}
		try {
			const nextText = updateDotEnvPreservingLines(currentText, operations, { projectRoot });
			await writeTextFileAtomic(envPath, nextText);
			ProjectRuntimeContext.getInstance(this.context).notifyRuntimeStateChanged();
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			throw new Error(maskSecrets(msg, secretsToMask));
		}
	}

	private async handleAddEnvToGitignore(projectRoot: string): Promise<boolean> {
		const gitignorePath = path.join(projectRoot, '.gitignore');
		let existing = '';
		if (fssync.existsSync(gitignorePath)) {
			existing = await fs.readFile(gitignorePath, 'utf8');
		}
		const { updated, changed } = appendGitignoreRuleIfMissing(existing, '.env');
		if (!changed) {
			return false;
		}
		await writeTextFileAtomic(gitignorePath, updated);
		return true;
	}
}

async function buildHtml(webview: vscode.Webview, extensionUri: vscode.Uri): Promise<string> {
	const nonce = randomBytes(16).toString('base64');
	const uiTheme = readAgyUiThemeConfig();
	const cssUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'profile-editor.css')
	).toString();
	const jsUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'profile-editor.js')
	).toString();

	const template = await loadWebviewTemplate(extensionUri, 'profile-editor.html');
	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyUiCssUri(webview, extensionUri),
		AGY_UI_ATTRS: agyUiThemeHtmlAttrs(uiTheme),
		CSS_URI: cssUri,
		JS_URI: jsUri,
		JSON_LABEL: CHROME_LABELS.json,
	});
}
