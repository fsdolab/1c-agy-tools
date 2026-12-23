/**
 * Список информационных баз платформы в панели «1С: Администрирование» (Studio WebviewView).
 *
 * Панель доступна всегда: запускают базы и без открытого проекта 1С,
 * а при наличии проекта 1С подхватывает `.agt/infobase-links.json` и `.env`.
 */

import * as vscode from 'vscode';
import { startupDirectory } from '../../shared/infobaseList';
import { logger } from '../../shared/logger';
import { currentRoot, onDidChangeCurrentProject } from '../../shared/workspaceProjects';
import { IBASES_VIEW_ID } from './constants';
import { registerIbasesCommands } from './ibasesCommands';
import { IbasesStudioViewProvider } from './ibasesStudioView';
import { configureInfobaseImportPanelProviders, type InfobaseImportPanelProviders } from './infobaseImportPanel';
import { syncDevInfobaseFromEnv } from './infobaseLinksStore';
import { watchInfobaseList } from './watchInfobaseList';

const log = logger.scope('ibases');

/**
 * Регистрирует Studio-представление списка информационных баз и его команды.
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
	const watch = watchInfobaseList(() => provider.refresh(), startupDirectory());

	const syncActiveProjectEnv = (): void => {
		const root = currentRoot();
		if (!root) {
			return;
		}
		void syncDevInfobaseFromEnv(root, context?.secrets)
			.then(() => {
				provider.refresh();
			})
			.catch((err) => {
				log.warn(`ошибка автодетекта ИБ из .env: ${err instanceof Error ? err.message : String(err)}`);
			});
	};

	const projectSub = onDidChangeCurrentProject(() => {
		syncActiveProjectEnv();
	});
	syncActiveProjectEnv();

	log.info('список информационных баз (Studio) готов');
	return [
		viewRegistration,
		watch,
		projectSub,
		provider,
		...registerIbasesCommands(provider, context),
	];
}
