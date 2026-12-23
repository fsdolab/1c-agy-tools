import { environmentLabel } from '../../shared/environments';
import {
	profileLinks,
	serviceFileClauses,
} from './profileLinks';

const REPORT_FRAMEWORKS = ['vanessa', 'yaxunit', 'syntax-check'] as const;

/** Откуда брать ИБ и окружение для первой строки прогона. */
export interface LaunchPrefaceSource {
	launchSummary(): {
		infobaseName?: string;
		connect?: string;
		envId?: string;
		envFiles: readonly string[];
		platformVersion?: string;
	};
	activeEnvironment(): { id?: string; files: readonly string[]; variables: Record<string, string> };
}

/**
 * Первая строка прогона: выбранная ИБ, служебные файлы фреймворков и окружение.
 *
 * @param source - Контекст запуска проекта
 * @param root - Корень проекта
 * @param ids - Фреймворки этого запуска
 * @returns Текст без завершающего перевода строки; пусто, если писать нечего
 */
export async function formatLaunchPreface(
	source: LaunchPrefaceSource,
	root: string,
	ids: readonly string[],
): Promise<string> {
	const watched = ids.filter((id) => (REPORT_FRAMEWORKS as readonly string[]).includes(id));
	const summary = source.launchSummary();
	const environment = source.activeEnvironment();
	const parts: string[] = [];

	const ibDisplay = summary.infobaseName ?? summary.connect;
	if (ibDisplay) {
		parts.push(`ИБ: ${ibDisplay}`);
	}
	if (watched.length > 0) {
		const links = await profileLinks(root);
		parts.push(...serviceFileClauses(links, watched));
	}
	if (environment.files.length > 0) {
		const names = Object.keys(environment.variables);
		const label = environmentLabel(environment.id, [...environment.files]);
		const listed = environment.files.join(', ');
		parts.push(`окружение: ${label} (${listed}${names.length > 0 ? `: ${names.join(', ')}` : ''})`);
	}
	const text = parts.join('; ');
	return text === '' ? '' : `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
