import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { BaseCommand } from './baseCommand';
import { logger } from '../shared/logger';
import { readTemplate } from '../features/serviceFiles/templates';
import { getServiceFileSpec, SERVICE_FILES, type ServiceFileSpec } from '../features/serviceFiles/registry';
import { canRecreateServiceFile, recreatePicksParts, recreateServiceFile } from '../features/serviceFiles/recreate';
import { PIPELINES_FILE_REL_PATH } from '../shared/pipelines/pipelineTypes';
import {
	AGT_HOOKS_REL_PATH,
	AGT_INFOBASE_LINKS_REL_PATH,
	AGT_PIPELINES_REL_PATH,
} from '../shared/projectStateDir';
import { isPipelineTemplatesNode, serviceRowOf } from '../features/serviceFiles/serviceFilesTree';
import { buildInfobaseLinksJson, buildVscodeLaunchJson } from '../features/serviceFiles/envJsonBuilder';
import {
	DEFAULT_VRD_TEMPLATE,
	HOOKS_DEFAULTS,
	PIPELINES_DEFAULTS,
} from '../features/serviceFiles/envDefaults';
import { notifyQuiet } from '../shared/notify';
import { newEnvironmentText } from '../shared/environments';
import { projectEnvironmentVariables } from '../features/launch/projectEnvironmentVariables';
import { writeBuildFile } from '../features/serviceFiles/buildFile';
import { variantPath, type ServiceFileKind } from '../features/serviceFiles/catalog';

const log = logger.scope('serviceFiles');

async function fileExists(fullPath: string): Promise<boolean> {
	try {
		await fs.access(fullPath);
		return true;
	} catch {
		return false;
	}
}

/**
 * Команды создания и обновления служебных файлов проекта 1С:EDT / AGY.
 *
 * Источник шаблонов — `resources/templates/`. Файлы не перезатираются: если файл
 * есть — он открывается, если нет — создаётся из шаблона или значений по умолчанию.
 */
export class ServiceFilesCommands extends BaseCommand {
	private refreshTree(): void {
		void vscode.commands.executeCommand('1c-agy-tools.tools.refresh', { silent: true });
	}

	private refreshProfileStatusBar(): void {
		void vscode.commands.executeCommand('1c-agy-tools.env.statusBarRefresh').then(undefined, () => undefined);
	}

	/** Открывает файл текстом. Создание из панели файл не открывает: это делает следующий щелчок. */
	private async openText(fullPath: string, createOnly: boolean): Promise<void> {
		if (createOnly) {
			return;
		}
		const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(fullPath));
		await vscode.window.showTextDocument(doc);
	}

	/**
	 * Создаёт файл из шаблона, если его ещё нет.
	 *
	 * @param spec - Описание файла
	 * @param openExisting - Открыть файл, если он уже существует
	 * @returns true, если файл создан
	 */
	private async createFromSpec(spec: ServiceFileSpec, openExisting: boolean): Promise<boolean> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			return false;
		}
		const fullPath = path.join(workspaceRoot, spec.relPath);

		if (await fileExists(fullPath)) {
			if (openExisting) {
				const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(fullPath));
				await vscode.window.showTextDocument(doc);
			}
			return false;
		}

		if (!spec.templateName) {
			log.warn(`createFromSpec вызван для файла без шаблона: ${spec.id}`);
			return false;
		}

		const extensionPath = this.runtime.getExtensionPath();
		if (!extensionPath) {
			void vscode.window.showErrorMessage('Расширение не активировано, путь к ресурсам недоступен');
			return false;
		}

		let template: string;
		try {
			template = await readTemplate(extensionPath, spec.templateName);
		} catch (error) {
			const errMsg = (error as Error).message;
			log.error(`Не удалось прочитать шаблон ${spec.templateName}: ${errMsg}`);
			void vscode.window.showErrorMessage(`Не найден шаблон ${spec.templateName}`);
			return false;
		}

		await fs.mkdir(path.dirname(fullPath), { recursive: true });
		await fs.writeFile(fullPath, template, 'utf8');
		return true;
	}

	/**
	 * Открывает существующий служебный файл, либо создаёт отсутствующий.
	 * Из панели отсутствующий файл только создаётся: createOnly не открывает редактор.
	 *
	 * @param specId - Идентификатор файла из реестра
	 */
	async ensure(specId: string, nonInteractive = false, createOnly = false): Promise<void> {
		if (specId === 'environment' || specId === 'environmentLocal') {
			await this.ensureDotEnv(specId === 'environmentLocal' ? '.env.local' : '.env', createOnly);
			return;
		}
		if (specId === 'infobaseLinks') {
			await this.ensureInfobaseLinks(createOnly);
			return;
		}
		if (specId === 'vscodeLaunch') {
			await this.ensureVscodeLaunch(nonInteractive, createOnly);
			return;
		}
		if (specId === 'defaultVrd') {
			await this.ensureTextContent('default.vrd', DEFAULT_VRD_TEMPLATE, createOnly);
			return;
		}
		const spec = getServiceFileSpec(specId);
		if (!spec) {
			log.warn(`Неизвестный служебный файл: ${specId}`);
			return;
		}
		if (spec.id === 'hooks') {
			await this.ensureFromDefaults(spec, HOOKS_DEFAULTS, createOnly);
			return;
		}
		if (spec.id === 'pipelines') {
			await this.ensureFromDefaults(spec, PIPELINES_DEFAULTS, createOnly);
			return;
		}
		if (await this.createFromSpec(spec, !createOnly)) {
			this.refreshTree();
			notifyQuiet(`Создан ${spec.relPath}`);
		}
	}

	private async ensureDotEnv(relPath: '.env' | '.env.local', createOnly = false): Promise<void> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			return;
		}
		const fullPath = path.join(workspaceRoot, relPath);
		if (!(await fileExists(fullPath))) {
			const text = newEnvironmentText(await projectEnvironmentVariables(workspaceRoot));
			await fs.writeFile(fullPath, text, 'utf8');
			log.info(`Создан ${relPath}`);
			notifyQuiet(`Создан ${relPath}`);
		}
		this.refreshTree();
		this.refreshProfileStatusBar();
		await this.openText(fullPath, createOnly);
	}

	private async ensureInfobaseLinks(createOnly = false): Promise<void> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			return;
		}
		const fullPath = path.join(workspaceRoot, AGT_INFOBASE_LINKS_REL_PATH);
		if (!(await fileExists(fullPath))) {
			await fs.mkdir(path.dirname(fullPath), { recursive: true });
			await fs.writeFile(fullPath, buildInfobaseLinksJson(), 'utf8');
			log.info(`Создан ${AGT_INFOBASE_LINKS_REL_PATH}`);
			notifyQuiet(`Создан ${AGT_INFOBASE_LINKS_REL_PATH}`);
			this.refreshTree();
			this.refreshProfileStatusBar();
		}
		if (!createOnly) {
			await vscode.commands.executeCommand('1c-agy-tools.env.openProfileEditor', vscode.Uri.file(fullPath));
		}
	}

	private async ensureVscodeLaunch(nonInteractive = false, createOnly = false): Promise<void> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			return;
		}
		const relPath = '.vscode/launch.json';
		const fullPath = path.join(workspaceRoot, relPath);
		if (await fileExists(fullPath)) {
			await this.openText(fullPath, createOnly);
			return;
		}
		const content = await buildVscodeLaunchJson(nonInteractive, workspaceRoot);
		if (content === undefined) {
			return;
		}
		await fs.mkdir(path.dirname(fullPath), { recursive: true });
		await fs.writeFile(fullPath, content, 'utf8');
		log.info(`Создан ${relPath}`);
		notifyQuiet(`Создан ${relPath}`);
		this.refreshTree();
		await this.openText(fullPath, createOnly);
	}

	private async ensureTextContent(relPath: string, content: string, createOnly = false): Promise<void> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			return;
		}
		const fullPath = path.join(workspaceRoot, relPath);
		if (!(await fileExists(fullPath))) {
			await fs.mkdir(path.dirname(fullPath), { recursive: true });
			await fs.writeFile(fullPath, content, 'utf8');
			log.info(`Создан ${relPath}`);
			notifyQuiet(`Создан ${relPath}`);
			this.refreshTree();
		}
		await this.openText(fullPath, createOnly);
	}

	private async ensureFromDefaults(spec: ServiceFileSpec, defaults: object, createOnly = false): Promise<void> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			return;
		}
		const fullPath = path.join(workspaceRoot, spec.relPath);
		if (!(await fileExists(fullPath))) {
			await fs.mkdir(path.dirname(fullPath), { recursive: true });
			await fs.writeFile(fullPath, `${JSON.stringify(defaults, null, 4)}\n`, 'utf8');
			log.info(`Создан служебный файл ${spec.relPath}`);
			notifyQuiet(`Создан ${spec.relPath}`);
			this.refreshTree();
		}
		await this.openText(fullPath, createOnly);
	}

	/** Создаёт .gitignore для проекта 1С (если его нет). */
	async createGitignore(): Promise<void> {
		await this.ensure('gitignore');
	}

	/** Создаёт .gitattributes (если его нет). */
	async createGitattributes(): Promise<void> {
		await this.ensure('gitattributes');
	}

	/**
	 * Создаёт рекомендованный набор служебных файлов (только отсутствующие):
	 * `.gitignore`, `.gitattributes`, `.agt/infobase-links.json`, `.env`.
	 */
	async createRecommendedSet(): Promise<void> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			return;
		}
		const specs = SERVICE_FILES.filter((spec) => spec.recommended);
		const created: string[] = [];
		for (const spec of specs) {
			const fullPath = path.join(workspaceRoot, spec.relPath);
			if (spec.id === 'infobaseLinks') {
				if (!(await fileExists(fullPath))) {
					await fs.mkdir(path.dirname(fullPath), { recursive: true });
					await fs.writeFile(fullPath, buildInfobaseLinksJson(), 'utf8');
					created.push(spec.relPath);
				}
			} else if (spec.id === 'environment') {
				if (!(await fileExists(fullPath))) {
					const text = newEnvironmentText(await projectEnvironmentVariables(workspaceRoot));
					await fs.writeFile(fullPath, text, 'utf8');
					created.push(spec.relPath);
				}
			} else if (await this.createFromSpec(spec, false)) {
				created.push(spec.relPath);
			}
		}
		if (created.length > 0) {
			this.refreshTree();
			this.refreshProfileStatusBar();
			notifyQuiet(`Базовый набор служебных файлов готов, созданы: ${created.join(', ')}`);
		} else {
			notifyQuiet('Базовый набор служебных файлов уже есть');
		}
	}

	/** QuickPick выбора служебного файла для создания (с пометкой наличия). */
	async pickAndCreate(): Promise<void> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			return;
		}
		interface FileItem extends vscode.QuickPickItem {
			action: string;
		}
		const items: FileItem[] = [
			{
				label: '$(checklist) Базовый набор',
				description: '.gitignore, .gitattributes, .agt/infobase-links.json, .env',
				action: 'recommended',
			},
		];
		for (const spec of SERVICE_FILES) {
			if (spec.id === 'edtProject') {
				continue;
			}
			const exists = await fileExists(path.join(workspaceRoot, spec.relPath));
			items.push({
				label: `${exists ? '$(check)' : '$(add)'} ${spec.label}`,
				description: spec.description,
				action: spec.id,
			});
		}
		const picked = await vscode.window.showQuickPick(items, {
			title: 'Служебные файлы',
			placeHolder: 'Выберите служебный файл',
			ignoreFocusOut: true,
		});
		if (!picked) {
			return;
		}
		if (picked.action === 'recommended') {
			await this.createRecommendedSet();
			return;
		}
		await this.ensure(picked.action);
	}

	/**
	 * Записывает лежащий файл строки заново из шаблона, если человек подтвердил.
	 *
	 * @param element - Строка панели «Служебные файлы»
	 */
	async recreate(element: unknown): Promise<void> {
		const workspaceRoot = this.ensureWorkspace();
		const relPath = isPipelineTemplatesNode(element) ? PIPELINES_FILE_REL_PATH : serviceRowOf(element)?.relPath;
		if (!workspaceRoot || !relPath) {
			return;
		}
		if (!canRecreateServiceFile(relPath) || !(await fileExists(path.join(workspaceRoot, relPath)))) {
			return;
		}
		if (!recreatePicksParts(relPath)) {
			const answer = await vscode.window.showWarningMessage(
				`Пересоздать ${relPath}? Текущее содержимое будет потеряно.`,
				{ modal: true },
				'Пересоздать'
			);
			if (answer !== 'Пересоздать') {
				return;
			}
		}
		try {
			const written = await recreateServiceFile(workspaceRoot, relPath, {
				extensionPath: this.runtime.getExtensionPath(),
			});
			if (!written) {
				return;
			}
		} catch (error) {
			const errMsg = error instanceof Error ? error.message : String(error);
			log.error(`Не удалось пересоздать ${relPath}: ${errMsg}`);
			void vscode.window.showErrorMessage(`Не удалось пересоздать ${relPath}: ${errMsg}`);
			return;
		}
		log.info(`Пересоздан ${relPath}`);
		notifyQuiet(`Пересоздан ${relPath}`);
		this.refreshProfileStatusBar();
	}

	/**
	 * Создаёт файл сборки/настройки или открывает уже лежащий.
	 *
	 * @param relPath - Путь от корня, например tools/VAParams.ci.json
	 */
	async createBuildFile(relPath: unknown, createOnly = false): Promise<void> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot || typeof relPath !== 'string') {
			return;
		}
		const normalized = relPath.replace(/\\/g, '/');
		const known = knownBuildSpec(normalized);
		if (known) {
			await this.ensure(known, false, createOnly);
			return;
		}
		const fullPath = path.join(workspaceRoot, normalized);
		if (!(await fileExists(fullPath))) {
			await writeBuildFile(workspaceRoot, normalized, this.runtime.getExtensionPath());
			if (!(await fileExists(fullPath))) {
				void vscode.window.showErrorMessage(`Не удалось создать ${normalized}`);
				return;
			}
			notifyQuiet(`Создан ${normalized}`);
			this.refreshTree();
		}
		await this.openText(fullPath, createOnly);
	}

	/**
	 * Спрашивает идентификатор и создаёт tools/<имя>.<id>.json.
	 *
	 * @param kind - Вид файла: vanessa или yaxunit
	 */
	async addVariant(kind: unknown): Promise<void> {
		if (!isVariantKind(kind)) {
			return;
		}
		const pattern = variantPath(kind, 'dev')?.replace('.dev.json', '.<id>.json');
		if (!pattern) {
			return;
		}
		const input = await vscode.window.showInputBox({
			title: 'Новый файл',
			prompt: `Идентификатор, файл ${pattern}`,
			placeHolder: 'dev',
			ignoreFocusOut: true,
			validateInput: (value) => {
				const trimmed = value.trim();
				if (!trimmed) {
					return 'Укажите идентификатор';
				}
				if (!/^[A-Za-z0-9_.-]+$/.test(trimmed)) {
					return 'Допустимы латиница, цифры, точка, дефис и подчёркивание';
				}
				return undefined;
			},
		});
		if (input === undefined) {
			return;
		}
		const relPath = variantPath(kind, input.trim());
		if (relPath) {
			await this.createBuildFile(relPath, true);
		}
	}
}

function isVariantKind(kind: unknown): kind is ServiceFileKind {
	return kind === 'vanessa' || kind === 'yaxunit';
}

function knownBuildSpec(relPath: string): string | undefined {
	switch (relPath) {
		case '.gitignore':
			return 'gitignore';
		case '.gitattributes':
			return 'gitattributes';
		case AGT_INFOBASE_LINKS_REL_PATH:
			return 'infobaseLinks';
		case '.vscode/launch.json':
			return 'vscodeLaunch';
		case 'default.vrd':
			return 'defaultVrd';
		case AGT_HOOKS_REL_PATH:
			return 'hooks';
		case AGT_PIPELINES_REL_PATH:
			return 'pipelines';
		case 'tools/syntax-check-excludes.txt':
			return 'syntaxExcludes';
		case 'tools/VAParams.json':
			return 'vaParams';
		case 'tools/VAParams.init.json':
			return 'vaParamsInit';
		case 'tools/yaxunit.json':
			return 'yaxunit';
		default:
			return undefined;
	}
}
