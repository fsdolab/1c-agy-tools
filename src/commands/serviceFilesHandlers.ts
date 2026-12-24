/**
 * Функциональные обработчики создания и обновления служебных файлов проекта (`0 *Sync(`).
 *
 * @module commands/serviceFilesHandlers
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { projectEnvironmentVariables } from '../features/launch/ibsrvCore';
import {
	buildInfobaseLinksJson,
	buildVscodeLaunchJson,
	canRecreateServiceFile,
	DEFAULT_VRD_TEMPLATE,
	getServiceFileSpec,
	HOOKS_DEFAULTS,
	PIPELINES_DEFAULTS,
	readTemplate,
	recreatePicksParts,
	recreateServiceFile,
	SERVICE_FILES,
	variantPath,
	writeBuildFile,
	type ServiceFileKind,
	type ServiceFileSpec,
} from '../features/serviceFiles/serviceFilesCatalog';
import { isPipelineTemplatesNode, serviceRowOf } from '../features/serviceFiles/serviceFilesTreeProvider';
import { PIPELINES_FILE_REL_PATH } from '../shared/pipelines/pipelineEngine';
import { AGT_HOOKS_REL_PATH, AGT_INFOBASE_LINKS_REL_PATH, AGT_PIPELINES_REL_PATH } from '../shared/projectStateDir';
import { newEnvironmentText } from '../shared/runtime/envConfigStore';
import { logger, notifyQuiet } from '../shared/runtime/structuredLogger';
import { createCommandContext, ensureWorkspace, pathExists } from './commandExecutor';

const log = logger.scope('serviceFiles');

function refreshTree(): void {
	void vscode.commands.executeCommand('1c-agy-tools.tools.refresh', { silent: true });
}

function refreshProfileStatusBar(): void {
	void vscode.commands.executeCommand('1c-agy-tools.env.statusBarRefresh').then(undefined, () => undefined);
}

async function openTextFile(fullPath: string, createOnly: boolean): Promise<void> {
	if (createOnly) {
		return;
	}
	const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(fullPath));
	await vscode.window.showTextDocument(doc);
}

async function createFromSpec(spec: ServiceFileSpec, openExisting: boolean): Promise<boolean> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return false;
	}
	const fullPath = path.join(workspaceRoot, spec.relPath);
	if (await pathExists(fullPath)) {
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
	const extensionPath = ctx.runtime.getExtensionPath();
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

async function ensureDotEnv(relPath: '.env' | '.env.local', createOnly = false): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return;
	}
	const fullPath = path.join(workspaceRoot, relPath);
	if (!(await pathExists(fullPath))) {
		const text = newEnvironmentText(await projectEnvironmentVariables(workspaceRoot));
		await fs.writeFile(fullPath, text, 'utf8');
		log.info(`Создан ${relPath}`);
		notifyQuiet(`Создан ${relPath}`);
	}
	refreshTree();
	refreshProfileStatusBar();
	await openTextFile(fullPath, createOnly);
}

async function ensureInfobaseLinks(createOnly = false): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return;
	}
	const fullPath = path.join(workspaceRoot, AGT_INFOBASE_LINKS_REL_PATH);
	if (!(await pathExists(fullPath))) {
		await fs.mkdir(path.dirname(fullPath), { recursive: true });
		await fs.writeFile(fullPath, buildInfobaseLinksJson(), 'utf8');
		log.info(`Создан ${AGT_INFOBASE_LINKS_REL_PATH}`);
		notifyQuiet(`Создан ${AGT_INFOBASE_LINKS_REL_PATH}`);
		refreshTree();
		refreshProfileStatusBar();
	}
	if (!createOnly) {
		await vscode.commands.executeCommand('1c-agy-tools.env.openProfileEditor', vscode.Uri.file(fullPath));
	}
}

async function ensureVscodeLaunch(nonInteractive = false, createOnly = false): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return;
	}
	const relPath = '.vscode/launch.json';
	const fullPath = path.join(workspaceRoot, relPath);
	if (await pathExists(fullPath)) {
		await openTextFile(fullPath, createOnly);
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
	refreshTree();
	await openTextFile(fullPath, createOnly);
}

async function ensureTextContent(relPath: string, content: string, createOnly = false): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return;
	}
	const fullPath = path.join(workspaceRoot, relPath);
	if (!(await pathExists(fullPath))) {
		await fs.mkdir(path.dirname(fullPath), { recursive: true });
		await fs.writeFile(fullPath, content, 'utf8');
		log.info(`Создан ${relPath}`);
		notifyQuiet(`Создан ${relPath}`);
		refreshTree();
	}
	await openTextFile(fullPath, createOnly);
}

async function ensureFromDefaults(spec: ServiceFileSpec, defaults: object, createOnly = false): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return;
	}
	const fullPath = path.join(workspaceRoot, spec.relPath);
	if (!(await pathExists(fullPath))) {
		await fs.mkdir(path.dirname(fullPath), { recursive: true });
		await fs.writeFile(fullPath, `${JSON.stringify(defaults, null, 4)}\n`, 'utf8');
		log.info(`Создан служебный файл ${spec.relPath}`);
		notifyQuiet(`Создан ${spec.relPath}`);
		refreshTree();
	}
	await openTextFile(fullPath, createOnly);
}

/** Открывает существующий или создаёт отсутствующий служебный файл. */
export async function ensureServiceFile(
	specId: string,
	nonInteractive = false,
	createOnly = false
): Promise<void> {
	if (specId === 'environment' || specId === 'environmentLocal') {
		await ensureDotEnv(specId === 'environmentLocal' ? '.env.local' : '.env', createOnly);
		return;
	}
	if (specId === 'infobaseLinks') {
		await ensureInfobaseLinks(createOnly);
		return;
	}
	if (specId === 'vscodeLaunch') {
		await ensureVscodeLaunch(nonInteractive, createOnly);
		return;
	}
	if (specId === 'defaultVrd') {
		await ensureTextContent('default.vrd', DEFAULT_VRD_TEMPLATE, createOnly);
		return;
	}
	const spec = getServiceFileSpec(specId);
	if (!spec) {
		log.warn(`Неизвестный служебный файл: ${specId}`);
		return;
	}
	if (spec.id === 'hooks') {
		await ensureFromDefaults(spec, HOOKS_DEFAULTS, createOnly);
		return;
	}
	if (spec.id === 'pipelines') {
		await ensureFromDefaults(spec, PIPELINES_DEFAULTS, createOnly);
		return;
	}
	if (await createFromSpec(spec, !createOnly)) {
		refreshTree();
		notifyQuiet(`Создан ${spec.relPath}`);
	}
}

/** Создаёт `.gitignore` для проекта 1С, если его нет. */
export async function createGitignore(): Promise<void> {
	await ensureServiceFile('gitignore');
}

/** Создаёт `.gitattributes`, если его нет. */
export async function createGitattributes(): Promise<void> {
	await ensureServiceFile('gitattributes');
}

/** Создаёт рекомендованный базовый набор служебных файлов. */
export async function createRecommendedSet(): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return;
	}
	const specs = SERVICE_FILES.filter((spec) => spec.recommended);
	const created: string[] = [];
	for (const spec of specs) {
		const fullPath = path.join(workspaceRoot, spec.relPath);
		if (spec.id === 'infobaseLinks') {
			if (!(await pathExists(fullPath))) {
				await fs.mkdir(path.dirname(fullPath), { recursive: true });
				await fs.writeFile(fullPath, buildInfobaseLinksJson(), 'utf8');
				created.push(spec.relPath);
			}
		} else if (spec.id === 'environment') {
			if (!(await pathExists(fullPath))) {
				const text = newEnvironmentText(await projectEnvironmentVariables(workspaceRoot));
				await fs.writeFile(fullPath, text, 'utf8');
				created.push(spec.relPath);
			}
		} else if (await createFromSpec(spec, false)) {
			created.push(spec.relPath);
		}
	}
	if (created.length > 0) {
		refreshTree();
		refreshProfileStatusBar();
		notifyQuiet(`Базовый набор служебных файлов готов, созданы: ${created.join(', ')}`);
	} else {
		notifyQuiet('Базовый набор служебных файлов уже есть');
	}
}

/** QuickPick выбора служебного файла для создания. */
export async function pickAndCreateServiceFile(): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureWorkspace(ctx);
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
		const exists = await pathExists(path.join(workspaceRoot, spec.relPath));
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
		await createRecommendedSet();
		return;
	}
	await ensureServiceFile(picked.action);
}

/** Пересоздаёт служебный файл по элементу дерева после подтверждения. */
export async function recreateServiceFileCommand(element: unknown): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureWorkspace(ctx);
	const relPath = isPipelineTemplatesNode(element) ? PIPELINES_FILE_REL_PATH : serviceRowOf(element)?.relPath;
	if (!workspaceRoot || !relPath) {
		return;
	}
	if (!canRecreateServiceFile(relPath) || !(await pathExists(path.join(workspaceRoot, relPath)))) {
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
			extensionPath: ctx.runtime.getExtensionPath(),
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
	refreshProfileStatusBar();
}

/** Создаёт или открывает файл сборки/настройки по относительному пути. */
export async function createBuildFileCommand(relPath: unknown, createOnly = false): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot || typeof relPath !== 'string') {
		return;
	}
	const normalized = relPath.replace(/\\/g, '/');
	const known = knownBuildSpec(normalized);
	if (known) {
		await ensureServiceFile(known, false, createOnly);
		return;
	}
	const fullPath = path.join(workspaceRoot, normalized);
	if (!(await pathExists(fullPath))) {
		await writeBuildFile(workspaceRoot, normalized, ctx.runtime.getExtensionPath());
		if (!(await pathExists(fullPath))) {
			void vscode.window.showErrorMessage(`Не удалось создать ${normalized}`);
			return;
		}
		notifyQuiet(`Создан ${normalized}`);
		refreshTree();
	}
	await openTextFile(fullPath, createOnly);
}

/** Запрашивает идентификатор варианта и создаёт `tools/<имя>.<id>.json`. */
export async function addServiceVariantCommand(kind: unknown): Promise<void> {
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
		await createBuildFileCommand(relPath, true);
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
