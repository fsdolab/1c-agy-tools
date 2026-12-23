/**
 * Подписи проектов для панелей, окна выбора и строки состояния.
 * @module projects/projectPresentation
 */

import * as path from 'node:path';
import { SOURCE_FORMAT_LABELS } from '../../shared/activeConfiguration';
import { PROJECT_KIND_LABELS } from '../../shared/projectKind';
import type { SourceRoot } from '../../shared/projectLayout';
import {
	isFolderRootProject,
	projectDisplayName,
	projectTargetDir,
	sameProjectRoot,
	type ProjectCandidate,
	type WorkspaceProject,
} from '../../shared/workspaceProjects';

const SEPARATOR = ' · ';

/** Проект текущий: корень выбора совпадает с корнем проекта. */
export function isCurrentProject(project: WorkspaceProject, selectedRoot: string | undefined): boolean {
	return selectedRoot !== undefined && sameProjectRoot(project.root, selectedRoot);
}

/** Относительный путь через `/`. */
function relativeLocation(from: string, to: string): string {
	return path.relative(from, to).split(path.sep).join('/');
}

/** Проекты в корне папок рабочей области, затем найденные внутри папок; порядок внутри частей прежний. */
export function folderRootProjectsFirst<T extends WorkspaceProject>(projects: readonly T[]): T[] {
	return [...projects.filter(isFolderRootProject), ...projects.filter((project) => !isFolderRootProject(project))];
}

/**
 * Каталог проекта, найденного обходом в папке без файла проекта AGY, от каталога над
 * папкой рабочей области: `папка/fixtures` у `папка/fixtures/проект`. У проекта в
 * корне папки и у подпроекта его нет.
 */
export function nestedProjectLocation(project: WorkspaceProject): string | undefined {
	return project.subProject || isFolderRootProject(project)
		? undefined
		: relativeLocation(path.dirname(project.folder), path.dirname(project.root));
}

/** Формат, имя и версия конфигурации. */
export function configurationParts(configuration: SourceRoot | undefined): string[] {
	if (!configuration) {
		return [];
	}
	const version = configuration.version?.trim() ?? '';
	return [SOURCE_FORMAT_LABELS[configuration.format], configuration.name, version].filter((part) => part.length > 0);
}

/** Формат и имя конфигурации проекта, а без конфигурации его вид. */
function projectKindParts(project: WorkspaceProject): string[] {
	if (project.configuration) {
		return configurationParts(project.configuration);
	}
	return project.kind ? [PROJECT_KIND_LABELS[project.kind]] : [];
}

/** Что добавить в описание строки проекта. */
export interface ProjectDescriptionDetails {
	/** Путь подпроекта от корневого проекта или {@link nestedProjectLocation}. */
	location?: string;
	/** Именованный профиль запуска. */
	profile?: string;
	/** Выбранное окружение. */
	environment?: string;
	/** Версия платформы из `DT-INF/PROJECT.PMF` (`Runtime-Version`). */
	runtimeVersion?: string;
	/** Имя привязанной информационной базы из `.agt/infobase-links.json`. */
	linkedInfobase?: string;
}

/**
 * Описание строки проекта: «текущий», путь от корневого проекта, формат,
 * имя и версия конфигурации или вид проекта, версия платформы EDT,
 * именованный профиль, окружение и привязанная ИБ.
 *
 * @param project - Проект
 * @param current - Проект текущий
 * @param details - Путь, профиль, окружение, платформа и привязанная ИБ
 */
export function projectDescription(project: WorkspaceProject, current: boolean, details: ProjectDescriptionDetails = {}): string {
	const runtimeVersion = details.runtimeVersion?.trim() || project.runtimeVersion?.trim() || '';
	const linkedInfobase = details.linkedInfobase?.trim() || '';
	return [
		...(current ? ['текущий'] : []),
		...(details.location ? [details.location] : []),
		...projectKindParts(project),
		...(runtimeVersion ? [`платформа ${runtimeVersion}`] : []),
		...(details.profile ? [`профиль: ${details.profile}`] : []),
		...(details.environment ? [`окружение: ${details.environment}`] : []),
		...(linkedInfobase ? [`🔗 ${linkedInfobase}`] : []),
	].join(SEPARATOR);
}

/** Подсказка проекта: путь, формат, конфигурация, платформа EDT и привязанная ИБ. */
export function projectTooltip(project: WorkspaceProject, details: { linkedInfobase?: string } = {}): string {
	const lines = [project.root];
	if (project.configuration) {
		lines.push(`Формат: ${SOURCE_FORMAT_LABELS[project.configuration.format]}`);
		if (project.configuration.name) {
			lines.push(`Конфигурация: ${project.configuration.name}`);
		}
		if (project.configuration.version?.trim()) {
			lines.push(`Версия: ${project.configuration.version.trim()}`);
		}
	} else if (project.kind) {
		lines.push(`Вид: ${PROJECT_KIND_LABELS[project.kind]}`);
	}
	if (project.runtimeVersion?.trim()) {
		lines.push(`Платформа (EDT): ${project.runtimeVersion.trim()}`);
	}
	if (project.baseProject?.trim()) {
		lines.push(`Базовый проект: ${project.baseProject.trim()}`);
	}
	if (details.linkedInfobase?.trim()) {
		lines.push(`Привязанная ИБ: ${details.linkedInfobase.trim()}`);
	}
	return lines.join('\n');
}

/**
 * Находит базовую конфигурацию для расширения CFE по `Base-Project` из `DT-INF/PROJECT.PMF`.
 */
export function matchBaseProject(
	projects: readonly WorkspaceProject[],
	extension: WorkspaceProject
): WorkspaceProject | undefined {
	const baseName = extension.baseProject?.trim();
	if (!baseName) {
		return undefined;
	}
	const candidates = projects.filter((candidate) => !sameProjectRoot(candidate.root, extension.root));
	// Сначала ищем среди основных конфигураций (не расширений), затем среди остальных
	const primary = candidates.filter((candidate) => !candidate.baseProject && !candidate.configuration?.isExtension);
	const ordered = [...primary, ...candidates.filter((candidate) => !primary.includes(candidate))];

	const identifiers = (project: WorkspaceProject): string[] =>
		[
			project.edtProjectName,
			project.configuration?.name,
			path.basename(project.root),
			project.name,
		]
			.map((value) => value?.trim() ?? '')
			.filter((value) => value.length > 0);

	const exact = ordered.find((candidate) => identifiers(candidate).includes(baseName));
	if (exact) {
		return exact;
	}
	const baseLower = baseName.toLowerCase();
	return ordered.find((candidate) => identifiers(candidate).some((id) => id.toLowerCase() === baseLower));
}

/** Имя не проекта для показа: совпадающие имена различаются. */
export function candidateName(candidate: ProjectCandidate): string {
	return candidate.displayName ?? candidate.name;
}

/** Каталог конфигурации папки без файла проекта AGY, когда проект для неё ставится не в корень папки. */
function candidateConfigurationLocation(candidate: ProjectCandidate): string | undefined {
	return candidate.kind === 'folder' && !sameProjectRoot(projectTargetDir(candidate.configuration), candidate.root)
		? relativeLocation(candidate.root, candidate.configuration.dir)
		: undefined;
}

/** Описание не проекта. */
export function candidateDescription(candidate: ProjectCandidate): string {
	const location = candidateConfigurationLocation(candidate);
	return [
		...(candidate.kind === 'extraConfiguration' ? ['вторая конфигурация'] : []),
		...(location ? [location] : []),
		...configurationParts(candidate.configuration),
	].join(SEPARATOR);
}

/** Подсказка не проекта: каталог проекта и каталог конфигурации. */
export function candidateTooltip(candidate: ProjectCandidate): string {
	const lines = [candidate.root];
	if (!sameProjectRoot(candidate.configuration.dir, candidate.root)) {
		lines.push(`Конфигурация: ${candidate.configuration.dir}`);
	}
	return lines.join('\n');
}

/**
 * Текущий проект окна среди найденных.
 *
 * @param projects - Проекты окна
 * @param selectedRoot - Выбранный корень
 */
export function findCurrentProject(
	projects: readonly WorkspaceProject[],
	selectedRoot: string | undefined
): WorkspaceProject | undefined {
	return projects.find((project) => isCurrentProject(project, selectedRoot));
}

/** Имя текущего проекта, когда проектов больше одного. */
export function multipleProjectsCurrentName(
	projects: readonly WorkspaceProject[],
	selectedRoot: string | undefined
): string | undefined {
	if (projects.length <= 1) {
		return undefined;
	}
	const project = findCurrentProject(projects, selectedRoot);
	return project ? projectDisplayName(project, projects) : undefined;
}
