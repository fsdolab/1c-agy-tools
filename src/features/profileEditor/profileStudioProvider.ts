/**
 * Studio-редактор профилей проекта и привязок ИБ (`.agt/infobase-links.json` + `.env`).
 *
 * - Регистрация `CustomTextEditorProvider` (`1c-agy-tools.profileEditor`) для `**\/.agt/infobase-links.json`.
 * - Пароли привязок ИБ хранятся в `vscode.SecretStorage` (`infobaseSecretKey(id)`).
 * - Секреты `.env` (`/PASSWORD|PWD|SECRET|TOKEN|KEY|PASS/i`) маскируются и задаются write-only.
 * - Ключи `SYNC_IB_*` и любая привязка к `DEMOAI27-STR` (`*-STR`) заблокированы.
 *
 * @module profileEditor/profileStudioProvider
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { inCurrentProject } from '../../commands/commandExecutor';
import {
	agyUiCssUri,
	agyUiThemeHtmlAttrs,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import {
	infobaseSecretKey,
	type InfobaseLinkEntry,
	type InfobaseLinksFile,
} from '../../shared/infobaseLinksContract';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { infobaseLinksFilePath } from '../../shared/projectStateDir';
import { projectPlatformRoots } from '../../shared/runtime/platformConfig';
import {
	listPlatformVersionsInRoots,
	readInfobases,
	type InfobaseEntry,
} from '../../shared/runtime/platformLocator';
import { logger } from '../../shared/runtime/structuredLogger';
import { CHROME_LABELS } from '../../shared/studio/studioPanelRegistry';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/studio/webviewTemplate';
import { currentRoot } from '../../shared/workspace/activeProjectState';
import { showWorkspaceRequired } from '../../shared/workspace/projectContextAdapter';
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

const studioLog = logger.scope('profileEditor');

export const PROFILE_EDITOR_VIEW_TYPE = '1c-agy-tools.profileEditor';
export const OPEN_PROFILE_EDITOR_COMMAND = '1c-agy-tools.env.openProfileEditor';

const INITIAL_DOTENV_TEMPLATE = [
	'# Переменные окружения проекта 1С:EDT (секреты не коммитьте в Git)',
	'# EDT_PROJECT_SRC=./cfg',
	'# EDT_OUTPUT_DIR=./docs/metadata',
	'# PROJECT_PREFIX=app_',
	'# DEV_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMOAI27";',
	'# DEV_IB_USER=',
	'# DEV_IB_PASSWORD=',
	'',
].join('\n');

interface InfobaseLinkCardDto extends InfobaseLinkEntry {
	readonly hasPassword: boolean;
	readonly secretKeyId: string;
}

interface DotEnvStateDto {
	readonly exists: boolean;
	readonly fileName: string;
	readonly entries: readonly DotEnvEntryDto[];
	readonly gitIgnored?: boolean;
	readonly error?: string;
}

interface ProfileStudioModel {
	readonly fileName: string;
	readonly projectRoot: string;
	readonly parseError?: string;
	readonly defaultLinkId?: string;
	readonly links: readonly InfobaseLinkCardDto[];
	readonly platformVersions: readonly string[];
	readonly activeEnvironmentId?: string;
	readonly envFiles: readonly string[];
	readonly dotEnv: DotEnvStateDto;
}

type StudioWebviewMsg =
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

function resolveDocumentProjectRoot(document: vscode.TextDocument): string {
	const dir = path.dirname(document.uri.fsPath);
	if (path.basename(dir).toLowerCase() === '.agt') {
		return path.dirname(dir);
	}
	return currentRoot() ?? dir;
}

function queryGitIgnored(workspaceRoot: string, relPath: string): Promise<boolean | undefined> {
	return new Promise((resolve) => {
		const proc = spawn('git', ['check-ignore', '-q', '--', relPath], {
			cwd: workspaceRoot,
			windowsHide: true,
		});
		proc.on('error', () => resolve(undefined));
		proc.on('close', (code) => {
			resolve(code === 0 ? true : code === 1 ? false : undefined);
		});
	});
}

async function replaceDocumentContent(document: vscode.TextDocument, content: string): Promise<void> {
	if (content === document.getText()) {
		return;
	}
	const edit = new vscode.WorkspaceEdit();
	const lastLine = Math.max(0, document.lineCount - 1);
	const lastCol = document.lineAt(lastLine).text.length;
	edit.replace(document.uri, new vscode.Range(0, 0, lastLine, lastCol), content);
	await vscode.workspace.applyEdit(edit);
	await document.save();
}

async function writeAtomicUtf8(targetPath: string, content: string): Promise<void> {
	await fs.mkdir(path.dirname(targetPath), { recursive: true });
	const staging = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
	try {
		await fs.writeFile(staging, content, 'utf8');
		await fs.rename(staging, targetPath);
	} catch (error) {
		await fs.rm(staging, { force: true }).catch(() => undefined);
		throw error;
	}
}

async function existsAsync(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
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

	const linksPath = infobaseLinksFilePath(workspaceRoot);
	if (!(await existsAsync(linksPath))) {
		await writeAtomicUtf8(linksPath, EMPTY_INFOBASE_LINKS_SCAFFOLD);
	}
	await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(linksPath), PROFILE_EDITOR_VIEW_TYPE);
}

export function registerProfileEditorFeature(context: vscode.ExtensionContext): vscode.Disposable[] {
	return [
		vscode.window.registerCustomEditorProvider(
			PROFILE_EDITOR_VIEW_TYPE,
			new ProfileStudioProvider(context),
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

export class ProfileStudioProvider implements vscode.CustomTextEditorProvider {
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
		webviewPanel.webview.html = await renderProfileStudioHtml(webviewPanel.webview, this.context.extensionUri);

		const projectRoot = resolveDocumentProjectRoot(document);
		const runtime = ProjectRuntimeContext.getInstance(this.context);

		const sendTheme = (uiTheme = readAgyUiThemeConfig()): void => {
			void webviewPanel.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		};

		const sendModel = async (): Promise<void> => {
			const model = await this.collectModel(document, projectRoot);
			void webviewPanel.webview.postMessage({ type: 'model', model });
		};

		const sendNotice = (kind: 'ok' | 'error', scope: 'links' | 'dotenv', message: string): void => {
			void webviewPanel.webview.postMessage({ type: 'notice', kind, scope, message });
		};

		const envWatcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(projectRoot, '{.env,.env.*,.gitignore}')
		);

		const disposables: vscode.Disposable[] = [
			vscode.workspace.onDidChangeTextDocument((event) => {
				if (event.document.uri.toString() === document.uri.toString()) {
					void sendModel();
				}
			}),
			onDidChangeAnyTheme((uiTheme) => sendTheme(uiTheme)),
			runtime.onDidChangeRuntimeState(() => void sendModel()),
			envWatcher,
			envWatcher.onDidCreate(() => void sendModel()),
			envWatcher.onDidChange(() => void sendModel()),
			envWatcher.onDidDelete(() => void sendModel()),
		];

		webviewPanel.onDidDispose(() => {
			for (const item of disposables) {
				item.dispose();
			}
		});

		webviewPanel.webview.onDidReceiveMessage(async (msg: StudioWebviewMsg) => {
			try {
				switch (msg.type) {
					case 'ready':
						sendTheme();
						await sendModel();
						return;
					case 'refresh':
						await sendModel();
						return;
					case 'openJson':
						await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
						return;
					case 'openDotEnvText': {
						const envPath = path.join(projectRoot, '.env');
						if (!(await existsAsync(envPath))) {
							sendNotice('error', 'dotenv', 'Файл .env ещё не создан.');
							return;
						}
						await vscode.window.showTextDocument(vscode.Uri.file(envPath));
						return;
					}
					case 'upsertLink':
						await this.upsertLink(document, projectRoot, msg.draft);
						sendNotice('ok', 'links', `Привязка «${msg.draft.name.trim()}» сохранена.`);
						await sendModel();
						return;
					case 'removeLink':
						await this.removeLink(document, msg.linkId);
						sendNotice('ok', 'links', 'Привязка ИБ удалена.');
						await sendModel();
						return;
					case 'setDefaultLink':
						await this.setDefaultLink(document, msg.linkId);
						sendNotice('ok', 'links', 'Основная ИБ проекта обновлена.');
						await sendModel();
						return;
					case 'togglePinnedLink':
						await this.togglePinnedLink(document, msg.linkId, msg.pinned);
						await sendModel();
						return;
					case 'pickFromV8i': {
						const selected = await this.pickFromInfobaseList(projectRoot);
						if (!selected) {
							return;
						}
						if (msg.targetLinkId) {
							void webviewPanel.webview.postMessage({
								type: 'v8iPicked',
								targetLinkId: msg.targetLinkId,
								entry: {
									name: selected.name,
									connect: selected.connect,
									infobaseId: selected.id,
									platformVersion: selected.version,
								},
							});
						} else {
							await this.upsertLink(document, projectRoot, {
								name: selected.name,
								connect: selected.connect,
								infobaseId: selected.id,
								platformVersion: selected.version,
								pinned: true,
								source: 'wizard',
							});
							sendNotice('ok', 'links', `Добавлена ИБ «${selected.name}» из ibases.v8i.`);
							await sendModel();
						}
						return;
					}
					case 'setLinkPassword':
						await this.promptSetLinkPassword(document, msg.linkId, sendNotice);
						await sendModel();
						return;
					case 'clearLinkPassword':
						await this.clearLinkPassword(document, msg.linkId, sendNotice);
						await sendModel();
						return;
					case 'createDotEnv':
						await this.ensureDotEnvCreated(projectRoot);
						sendNotice('ok', 'dotenv', 'Создан файл .env в корне проекта.');
						await sendModel();
						return;
					case 'setEnvValue':
						await this.savePlainEnvValue(projectRoot, msg.key, msg.value);
						sendNotice('ok', 'dotenv', `Переменная ${msg.key.trim()} сохранена в .env.`);
						await sendModel();
						return;
					case 'setEnvSecret':
					case 'addEnvSecret':
						await this.promptSecretEnvValue(projectRoot, msg.key, sendNotice);
						await sendModel();
						return;
					case 'clearEnvSecret':
						await this.applyDotEnvPatch(projectRoot, [{ type: 'set', key: msg.key, value: '' }], []);
						sendNotice('ok', 'dotenv', `Значение секрета ${msg.key.trim()} очищено.`);
						await sendModel();
						return;
					case 'deleteEnvKey':
						await this.applyDotEnvPatch(projectRoot, [{ type: 'delete', key: msg.key }], []);
						sendNotice('ok', 'dotenv', `Переменная ${msg.key.trim()} удалена из .env.`);
						await sendModel();
						return;
					case 'addEnvToGitignore': {
						const added = await this.ensureGitignoreHasEnv(projectRoot);
						sendNotice(
							'ok',
							'dotenv',
							added ? 'Правило .env добавлено в .gitignore.' : '.env уже присутствует в .gitignore.'
						);
						await sendModel();
						return;
					}
				}
			} catch (error) {
				const safeMsg = maskSecrets(error instanceof Error ? error.message : String(error), []);
				const scope: 'links' | 'dotenv' = isDotEnvMessage(msg.type) ? 'dotenv' : 'links';
				studioLog.warn(`Ошибка операции ${msg.type}: ${safeMsg}`);
				sendNotice('error', scope, safeMsg);
				void vscode.window.showErrorMessage(safeMsg);
			}
		});

		sendTheme();
		await sendModel();
	}

	private readLinksModel(document: vscode.TextDocument): {
		file: InfobaseLinksFile;
		parseError?: string;
	} {
		const parsed = parseInfobaseLinksDocument(document.getText());
		if (!parsed.ok) {
			return { file: { version: 1, links: [] }, parseError: parsed.error };
		}
		return { file: parsed.file };
	}

	private async collectModel(
		document: vscode.TextDocument,
		projectRoot: string
	): Promise<ProfileStudioModel> {
		const fileName = path.basename(document.uri.fsPath) || 'infobase-links.json';
		const { file, parseError } = this.readLinksModel(document);

		const links: InfobaseLinkCardDto[] = await Promise.all(
			file.links.map(async (entry): Promise<InfobaseLinkCardDto> => {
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
		const dotEnv = await this.loadDotEnvState(projectRoot);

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

	private async loadDotEnvState(projectRoot: string): Promise<DotEnvStateDto> {
		const envPath = path.join(projectRoot, '.env');
		let content: string;
		try {
			content = await fs.readFile(envPath, 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
				return { exists: false, fileName: '.env', entries: [] };
			}
			const gitIgnored = await queryGitIgnored(projectRoot, '.env');
			return {
				exists: true,
				fileName: '.env',
				entries: [],
				...(gitIgnored !== undefined ? { gitIgnored } : {}),
				error: `Не удалось прочитать .env: ${error instanceof Error ? error.message : String(error)}`,
			};
		}

		const gitIgnored = await queryGitIgnored(projectRoot, '.env');
		const parsed = parseDotEnvEntries(content);
		return {
			exists: true,
			fileName: '.env',
			entries: parsed.entries,
			...(gitIgnored !== undefined ? { gitIgnored } : {}),
		};
	}

	private async upsertLink(
		document: vscode.TextDocument,
		projectRoot: string,
		draft: UpsertInfobaseLinkDraft
	): Promise<void> {
		const { file, parseError } = this.readLinksModel(document);
		if (parseError) {
			throw new Error(parseError);
		}
		const updated = upsertInfobaseLinkInModel(file, draft, { projectRoot });
		await replaceDocumentContent(document, serializeInfobaseLinksDocument(updated));
		ProjectRuntimeContext.getInstance(this.context).notifyRuntimeStateChanged();
	}

	private async removeLink(document: vscode.TextDocument, linkId: string): Promise<void> {
		const { file, parseError } = this.readLinksModel(document);
		if (parseError) {
			throw new Error(parseError);
		}
		const removed = file.links.find((item) => item.id === linkId);
		const updated = removeInfobaseLinkFromModel(file, linkId);
		await replaceDocumentContent(document, serializeInfobaseLinksDocument(updated));
		if (removed) {
			await this.clearEntryPasswords(removed);
		}
		ProjectRuntimeContext.getInstance(this.context).notifyRuntimeStateChanged();
	}

	private async setDefaultLink(document: vscode.TextDocument, linkId: string): Promise<void> {
		const { file, parseError } = this.readLinksModel(document);
		if (parseError) {
			throw new Error(parseError);
		}
		const updated = setDefaultInfobaseLinkInModel(file, linkId);
		await replaceDocumentContent(document, serializeInfobaseLinksDocument(updated));
		ProjectRuntimeContext.getInstance(this.context).notifyRuntimeStateChanged();
	}

	private async togglePinnedLink(
		document: vscode.TextDocument,
		linkId: string,
		pinned?: boolean
	): Promise<void> {
		const { file, parseError } = this.readLinksModel(document);
		if (parseError) {
			throw new Error(parseError);
		}
		const updated = togglePinnedInfobaseLinkInModel(file, linkId, pinned);
		await replaceDocumentContent(document, serializeInfobaseLinksDocument(updated));
		ProjectRuntimeContext.getInstance(this.context).notifyRuntimeStateChanged();
	}

	private async pickFromInfobaseList(projectRoot: string): Promise<InfobaseEntry | undefined> {
		const entries = readInfobases();
		const allowed: InfobaseEntry[] = [];
		let blocked = 0;

		for (const item of entries) {
			try {
				assertSafeInfobaseOperation(item.connect, projectRoot);
				allowed.push(item);
			} catch {
				blocked++;
			}
		}

		if (allowed.length === 0) {
			void vscode.window.showInformationMessage(
				blocked > 0
					? 'В списке ibases.v8i не найдено безопасных ИБ (сервисные базы *-STR скрыты).'
					: 'Список информационных баз ibases.v8i пуст.'
			);
			return undefined;
		}

		const picked = await vscode.window.showQuickPick(
			allowed.map((entry) => ({
				label: entry.name,
				description: entry.connect,
				detail:
					[entry.folder !== '/' ? entry.folder : undefined, entry.version ? `Платформа ${entry.version}` : undefined]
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

	private async promptSetLinkPassword(
		document: vscode.TextDocument,
		linkId: string,
		sendNotice: (kind: 'ok' | 'error', scope: 'links' | 'dotenv', message: string) => void
	): Promise<void> {
		const { file } = this.readLinksModel(document);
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
			await this.clearEntryPasswords(entry);
			sendNotice('ok', 'links', `Пароль для «${entry.name}» удалён из SecretStorage.`);
			return;
		}

		await this.context.secrets.store(infobaseSecretKey(entry.id), pwd);
		if (entry.connect.trim() !== entry.id.trim()) {
			await deleteInfobasePassword(this.context.secrets, entry.connect);
		}
		sendNotice('ok', 'links', `Пароль для «${entry.name}» сохранён в SecretStorage.`);
	}

	private async clearLinkPassword(
		document: vscode.TextDocument,
		linkId: string,
		sendNotice: (kind: 'ok' | 'error', scope: 'links' | 'dotenv', message: string) => void
	): Promise<void> {
		const { file } = this.readLinksModel(document);
		const entry = file.links.find((item) => item.id === linkId);
		if (!entry) {
			return;
		}
		await this.clearEntryPasswords(entry);
		sendNotice('ok', 'links', `Пароль для «${entry.name}» удалён из SecretStorage.`);
	}

	private async clearEntryPasswords(entry: InfobaseLinkEntry): Promise<void> {
		await deleteInfobasePassword(this.context.secrets, entry.id);
		if (entry.infobaseId) {
			await deleteInfobasePassword(this.context.secrets, entry.infobaseId);
		}
		if (entry.connect) {
			await deleteInfobasePassword(this.context.secrets, entry.connect);
		}
	}

	private async ensureDotEnvCreated(projectRoot: string): Promise<void> {
		const envPath = path.join(projectRoot, '.env');
		if (!(await existsAsync(envPath))) {
			await writeAtomicUtf8(envPath, INITIAL_DOTENV_TEMPLATE);
		}
		ProjectRuntimeContext.getInstance(this.context).notifyRuntimeStateChanged();
	}

	private async savePlainEnvValue(projectRoot: string, rawKey: string, value: string): Promise<void> {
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
		await this.applyDotEnvPatch(projectRoot, [{ type: 'set', key, value }], []);
	}

	private async promptSecretEnvValue(
		projectRoot: string,
		rawKey: string,
		sendNotice: (kind: 'ok' | 'error', scope: 'links' | 'dotenv', message: string) => void
	): Promise<void> {
		const key = rawKey.trim();
		if (!isValidDotEnvKey(key)) {
			throw new Error(`Недопустимое имя переменной .env: «${rawKey}».`);
		}
		if (isBlockedDotEnvKey(key)) {
			throw new Error(`Редактирование переменной «${key}» заблокировано (контур SYNC_IB_*).`);
		}
		const secret = await vscode.window.showInputBox({
			title: `Задать секрет ${key}`,
			prompt: 'Значение будет записано в .env в режиме write-only и никогда не отображается в интерфейсе.',
			password: true,
			ignoreFocusOut: true,
		});
		if (secret === undefined) {
			return;
		}
		await this.applyDotEnvPatch(
			projectRoot,
			[{ type: 'set', key, value: secret }],
			secret ? [secret] : []
		);
		sendNotice(
			'ok',
			'dotenv',
			secret
				? `Секрет ${key} сохранён в .env (скрыто).`
				: `Значение секрета ${key} очищено в .env.`
		);
	}

	private async applyDotEnvPatch(
		projectRoot: string,
		operations: readonly DotEnvPatchOperation[],
		secretsToMask: readonly string[]
	): Promise<void> {
		const envPath = path.join(projectRoot, '.env');
		let currentText = '';
		try {
			currentText = await fs.readFile(envPath, 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
				throw error;
			}
		}
		try {
			const nextText = updateDotEnvPreservingLines(currentText, operations, { projectRoot });
			await writeAtomicUtf8(envPath, nextText);
			ProjectRuntimeContext.getInstance(this.context).notifyRuntimeStateChanged();
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			throw new Error(maskSecrets(msg, secretsToMask));
		}
	}

	private async ensureGitignoreHasEnv(projectRoot: string): Promise<boolean> {
		const gitignorePath = path.join(projectRoot, '.gitignore');
		let existing = '';
		try {
			existing = await fs.readFile(gitignorePath, 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
				throw error;
			}
		}
		const { updated, changed } = appendGitignoreRuleIfMissing(existing, '.env');
		if (!changed) {
			return false;
		}
		await writeAtomicUtf8(gitignorePath, updated);
		return true;
	}
}

export const ProfileEditorProvider = ProfileStudioProvider;

function isDotEnvMessage(type: StudioWebviewMsg['type']): boolean {
	return (
		type === 'createDotEnv' ||
		type === 'setEnvValue' ||
		type === 'setEnvSecret' ||
		type === 'addEnvSecret' ||
		type === 'clearEnvSecret' ||
		type === 'deleteEnvKey' ||
		type === 'addEnvToGitignore' ||
		type === 'openDotEnvText'
	);
}

async function renderProfileStudioHtml(webview: vscode.Webview, extensionUri: vscode.Uri): Promise<string> {
	const nonce = randomBytes(16).toString('base64');
	const uiTheme = readAgyUiThemeConfig();
	const cssUri = webview
		.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'profile-editor.css'))
		.toString();
	const jsUri = webview
		.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'profile-editor.js'))
		.toString();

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
