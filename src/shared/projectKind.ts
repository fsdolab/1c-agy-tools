/**
 * Вид проекта: проект 1С в формате Конфигуратора или EDT, либо проект 1С без исходного кода.
 * @module projectKind
 */

import {
	hasAgyProjectMarkers,
	hasEdtProjectFiles,
	hasEdtSourceMarkers,
	resolveProjectLayout,
	type ProjectLayout,
	type SourceFormat,
} from './projectLayout';

/** Вид проекта: формат исходного кода 1С или `onec` без исходного кода. */
export type ProjectKind = SourceFormat | 'onec';

/** Подписи видов проектов. */
export const PROJECT_KIND_LABELS: Readonly<Record<ProjectKind, string>> = {
	designer: 'Конфигуратор',
	edt: 'EDT',
	onec: '1С',
};

/** Все виды проектов. */
export const PROJECT_KINDS: readonly ProjectKind[] = ['designer', 'edt', 'onec'];

/** Проект работает с платформой 1С. */
export function isOneCProjectKind(_kind: ProjectKind): boolean {
	return true;
}

/**
 * Вид проекта по его раскладке.
 *
 * @param layout - Раскладка корня проекта
 */
export function projectKindOf(layout: ProjectLayout): ProjectKind | undefined {
	const main = [
		...(layout.configuration ? [layout.configuration] : []),
		...layout.extensions,
		...layout.testExtensions,
	];
	if (main.length > 0) {
		return main[0].format;
	}
	const externals = [...layout.processors, ...layout.reports, ...layout.testProcessors];
	if (externals.length > 0) {
		return externals[0].format;
	}
	return undefined;
}

/**
 * Вид проекта в каталоге.
 *
 * Приоритет распознавания:
 * 1) `DT-INF/PROJECT.PMF`, `.project` с V8-природой или исходники EDT — `'edt'`;
 * 2) исходники Конфигуратора (`Configuration.xml`, `src/cf/Configuration.xml`,
 *    внешние отчёты/обработки) — `'designer'`;
 * 3) нативные маркеры AGY/1C (`.agt/infobase-links.json` или `.env` с
 *    `EDT_PROJECT_SRC` / `DEV_IB_CONNECTION`) — `'onec'`;
 * 4) иначе — `undefined`.
 *
 * @param root - Каталог проекта
 */
export async function detectProjectKind(root: string): Promise<ProjectKind | undefined> {
	if (await hasEdtProjectFiles(root)) {
		return 'edt';
	}
	if (await hasEdtSourceMarkers(root)) {
		return 'edt';
	}
	const layout = await resolveProjectLayout(root).catch(() => undefined);
	const fromLayout = layout ? projectKindOf(layout) : undefined;
	if (fromLayout) {
		return fromLayout;
	}
	if (await hasAgyProjectMarkers(root)) {
		return 'onec';
	}
	return undefined;
}
