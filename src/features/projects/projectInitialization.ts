/**
 * Инициализация проекта: `.agt/infobase-links.json` в папке рабочей области или у найденной конфигурации.
 * @module projects/projectInitialization
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../shared/logger';
import { hasAgyProjectMarkersSync } from '../../shared/projectLayout';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';
import {
	normalizeProjectRoot,
	ProjectFileExistsError,
	projectRootKey,
	type ProjectCandidate,
	type WorkspaceFolderRef,
} from '../../shared/workspaceProjects';
import { failure, type ProjectCommandResult } from './projectList';
import { candidateDescription, candidateName } from './projectPresentation';
import type { WorkspaceProjectsSource } from './workspaceProjectsSource';

const log = logger.scope('projects');

/** Каталог, который можно сделать проектом. */
export interface InitializeChoice {
	dir: string;
	label: string;
	description?: string;
	detail: string;
}

/** Вопросы пользователю при инициализации. */
export interface InitializeProjectUi {
	pickDirectory(choices: readonly InitializeChoice[]): Promise<string | undefined>;
	openProjectFile(file: string): Promise<void>;
	noFolder(): void;
}

/** Данные `project.initialize`. */
export interface ProjectInitializationData {
	root?: string;
	current?: string;
}

/**
 * Папки рабочей области и не проекты, в которых можно создать `.agt/infobase-links.json`.
 *
 * @param folders - Папки по порядку рабочей области
 * @param candidates - Не проекты окна
 */
export function initializeChoices(
	folders: readonly WorkspaceFolderRef[],
	candidates: readonly ProjectCandidate[]
): InitializeChoice[] {
	const choices: InitializeChoice[] = [];
	const seen = new Set<string>();
	for (const folder of folders) {
		const dir = normalizeProjectRoot(folder.root);
		const key = projectRootKey(dir);
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		const candidate = candidates.find((item) => projectRootKey(item.root) === key);
		choices.push({
			dir,
			label: folder.name,
			description: hasAgyProjectMarkersSync(dir) ? 'уже проект' : candidate ? candidateDescription(candidate) : undefined,
			detail: dir,
		});
	}
	for (const candidate of candidates) {
		const key = projectRootKey(candidate.root);
		if (!seen.has(key)) {
			seen.add(key);
			choices.push({
				dir: candidate.root,
				label: candidateName(candidate),
				description: candidateDescription(candidate),
				detail: candidate.root,
			});
		}
	}
	return choices;
}

/**
 * Создаёт `.agt/infobase-links.json` и делает проект текущим.
 *
 * Без каталога берёт единственный вариант или спрашивает каталог.
 *
 * @param source - Проекты окна
 * @param target - Каталог проекта
 * @param ui - Вопросы пользователю
 * @returns корень проекта; undefined, если пользователь отказался
 */
export async function initializeProject(
	source: WorkspaceProjectsSource,
	target: string | undefined,
	ui: InitializeProjectUi
): Promise<string | undefined> {
	let dir = target;
	if (dir === undefined) {
		const choices = initializeChoices(source.folders(), await source.listCandidates());
		if (choices.length === 0) {
			ui.noFolder();
			return undefined;
		}
		dir = choices.length === 1 ? choices[0].dir : await ui.pickDirectory(choices);
		if (dir === undefined) {
			return undefined;
		}
	}
	let root: string;
	try {
		root = await source.createProjectFile(dir);
	} catch (error) {
		if (!(error instanceof ProjectFileExistsError)) {
			throw error;
		}
		root = await source.createProjectFile(dir, { overwrite: true });
	}
	const file = path.join(normalizeProjectRoot(dir), AGT_INFOBASE_LINKS_REL_PATH);
	log.info(`создан ${file}`);
	await ui.openProjectFile(file);
	return root;
}

const INITIALIZE_TITLE = 'Инициализировать проект';

const interactiveUi: InitializeProjectUi = {
	async pickDirectory(choices) {
		const picked = await vscode.window.showQuickPick(
			choices.map((choice) => ({ label: choice.label, description: choice.description, detail: choice.detail, dir: choice.dir })),
			{ title: INITIALIZE_TITLE, placeHolder: 'Каталог, в котором создать .agt/infobase-links.json', matchOnDetail: true }
		);
		return picked?.dir;
	},
	async openProjectFile(file) {
		const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
		await vscode.window.showTextDocument(document);
	},
	noFolder() {
		void vscode.window.showInformationMessage('Откройте папку, в которой создать проект.');
	},
};

/**
 * Инициализация проекта с вопросами пользователю; ошибка показывается сообщением.
 *
 * @param source - Проекты окна
 * @param target - Каталог проекта
 */
export async function initializeProjectInteractive(
	source: WorkspaceProjectsSource,
	target?: string
): Promise<string | undefined> {
	try {
		return await initializeProject(source, target, interactiveUi);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		log.error(`не удалось создать .agt/infobase-links.json: ${message}`);
		void vscode.window.showErrorMessage(`Не удалось создать файл проекта: ${message}`);
		return undefined;
	}
}

/**
 * Инициализация проекта без вопросов: для агента.
 *
 * @param source - Проекты окна
 * @param target - Каталог проекта; без него единственный вариант
 */
export async function initializeProjectResult(
	source: WorkspaceProjectsSource,
	target: string | undefined
): Promise<ProjectCommandResult<ProjectInitializationData>> {
	let dir = target;
	if (dir === undefined) {
		const choices = initializeChoices(source.folders(), await source.listCandidates());
		if (choices.length !== 1) {
			const message =
				choices.length === 0
					? 'В рабочей области нет папки, в которой создать проект.'
					: `Передайте каталог проекта в параметре root. Варианты:\n${choices.map((choice) => choice.dir).join('\n')}`;
			return failure(message, { current: source.selectedRoot() });
		}
		dir = choices[0].dir;
	}
	try {
		const root = await source.createProjectFile(dir);
		log.info(`создан ${path.join(normalizeProjectRoot(dir), AGT_INFOBASE_LINKS_REL_PATH)}`);
		return { success: true, exitCode: 0, stdout: '', stderr: '', data: { root, current: source.selectedRoot() } };
	} catch (error) {
		const message =
			error instanceof ProjectFileExistsError
				? `Файл проекта уже есть: ${error.file}`
				: `Не удалось создать файл проекта: ${error instanceof Error ? error.message : String(error)}`;
		return failure(message, { current: source.selectedRoot() });
	}
}
