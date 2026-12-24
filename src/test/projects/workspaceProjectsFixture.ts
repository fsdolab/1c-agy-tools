import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { invalidateProjectLayout, setLayoutBoundaries, setLayoutExclusions } from '../../shared/workspace/layoutScanner';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';
import { normalizeProjectRoot, type WorkspaceFolderRef } from '../../shared/workspace/projectDiscovery';
import { WorkspaceProjects } from '../../shared/workspace/activeProjectState';
import { instanceProjectsSource, type WorkspaceProjectsSource } from '../../features/projects/projectRegistryStore';

export const FIXTURES = path.resolve(__dirname, '../../../src/test/fixtures/workspaceProjects');

export const at = (...parts: string[]): string => normalizeProjectRoot(path.join(FIXTURES, ...parts));

export const PROJECT = at('проект');
export const SUB_PROJECT = at('проект', 'src', 'cfe', 'подпроект');
export const NOT_PROJECT = at('без-packagedef');
export const TWO_CONFIGURATIONS = at('две-конфигурации');
export const DELIVERY = at('две-конфигурации', 'поставка');
export const ACCOUNTING = at('две-конфигурации', 'учёт');

export const folder = (root: string): WorkspaceFolderRef => ({ name: path.basename(root), root });

/** Создаёт `.agt/infobase-links.json` в каталоге, чтобы он определялся как проект/подпроект. */
export function seedAgyLinks(dir: string): string {
	const file = path.join(dir, AGT_INFOBASE_LINKS_REL_PATH);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify({ version: 1, links: [] }, null, 2), 'utf8');
	return file;
}

/** Раскладка без настроек и границ окна расширения. */
export function resetLayout(): void {
	setLayoutExclusions(() => []);
	setLayoutBoundaries(() => []);
	invalidateProjectLayout();
}

/** Проекты отдельного экземпляра над папками. */
export interface ProjectsFixture {
	instance: WorkspaceProjects;
	source: WorkspaceProjectsSource;
	folders: WorkspaceFolderRef[];
}

/**
 * Экземпляр проектов над папками после полного обнаружения.
 *
 * @param roots - Корни папок рабочей области
 */
export async function detectedProjects(roots: readonly string[]): Promise<ProjectsFixture> {
	const folders = roots.map(folder);
	const instance = new WorkspaceProjects({ folders: () => folders });
	await instance.refresh();
	return { instance, source: instanceProjectsSource(instance, () => folders), folders };
}

/**
 * Создаёт неинициализированную папку-кандидат с конфигурацией в `dump/`
 * (глубже `src/cf/`, чтобы папка определялась как `folder` candidate, а не готовый проект).
 */
export function createCandidateFolder(parentDir: string, name = 'без-проекта'): string {
	const root = normalizeProjectRoot(path.join(parentDir, name));
	fs.cpSync(path.join(FIXTURES, 'без-packagedef', 'src', 'cf'), path.join(root, 'dump'), { recursive: true });
	return root;
}

/**
 * Папки с одинаковыми именами не проектов: два проекта со вторыми конфигурациями
 * `первая` и `вторая`, затем две папки `кандидат` в разных каталогах.
 */
export function sameNamedCandidates(): { roots: string[]; dispose: () => void } {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-same-names-'));
	const first = normalizeProjectRoot(path.join(base, 'первая'));
	const second = normalizeProjectRoot(path.join(base, 'вторая'));
	fs.cpSync(path.join(FIXTURES, 'две-конфигурации'), first, { recursive: true });
	fs.cpSync(path.join(FIXTURES, 'две-конфигурации'), second, { recursive: true });
	const x = createCandidateFolder(path.join(base, 'x'), 'кандидат');
	const y = createCandidateFolder(path.join(base, 'y'), 'кандидат');
	return { roots: [first, second, x, y], dispose: () => fs.rmSync(base, { recursive: true, force: true }) };
}

/**
 * Копии каталогов фикстуры во временном каталоге: для `проект` и `розница`
 * подпроекты получают `.agt/infobase-links.json`.
 *
 * @param names - Каталоги фикстуры
 */
export function copyFixtures(...names: string[]): { roots: string[]; dispose: () => void } {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-ui-'));
	const roots = names.map((name) => {
		const root = normalizeProjectRoot(path.join(base, name));
		fs.cpSync(path.join(FIXTURES, name), root, { recursive: true });
		if (name === 'проект') {
			seedAgyLinks(path.join(root, 'src', 'cfe', 'подпроект'));
		} else if (name === 'розница') {
			seedAgyLinks(path.join(root, 'src', 'cfe', 'менеджер-пакетов'));
			seedAgyLinks(path.join(root, 'src', 'cfe', 'метрики'));
			seedAgyLinks(path.join(root, 'src', 'cfe', 'метрики', 'src', 'cfe', 'экспорт'));
		}
		return root;
	});
	return { roots, dispose: () => fs.rmSync(base, { recursive: true, force: true }) };
}
