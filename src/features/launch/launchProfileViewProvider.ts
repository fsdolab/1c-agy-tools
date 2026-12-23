/**
 * TreeDataProvider плашки «Профиль запуска» в панели «1С: Инструменты».
 *
 * Показывает привязанную ИБ по умолчанию (`.agt/infobase-links.json`), активное
 * окружение (`.env` / `.env.<имя>`), версию платформы и проект 1С:EDT.
 * Каждый пункт кликабелен.
 */

import * as vscode from 'vscode';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { environmentLabel } from '../../shared/environments';
import { configurationScope } from '../../shared/activeConfiguration';
import { onDidChangeCurrentProject, onDidChangeProjects } from '../../shared/workspaceProjects';
import { watchGitHead } from '../../shared/gitHeadWatch';
import { edtProjectName, readEdtSettings, resolveEdt } from '../edt/edtRunner';

/** Элемент плашки профиля. */
function item(
	label: string,
	icon: string,
	tooltip: string,
	command?: vscode.Command
): vscode.TreeItem {
	const treeItem = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
	treeItem.iconPath = new vscode.ThemeIcon(icon);
	treeItem.tooltip = tooltip;
	treeItem.command = command;
	return treeItem;
}

export class LaunchProfileViewProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
	private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
	public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
	private readonly disposables: vscode.Disposable[] = [];
	/** Проект активной конфигурации, если она в формате 1С:EDT. */
	private edtProject: string | undefined;
	/** Наблюдатель за файлами профиля и `.env` текущего проекта. */
	private projectWatcher: vscode.Disposable | undefined;

	constructor(private readonly runtime: ProjectRuntimeContext) {
		this.disposables.push(
			this.runtime.onDidChangeActiveEnvironment(() => this.refresh()),
			this.runtime.onDidChangeRuntimeState(() => this.refresh()),
			onDidChangeProjects(() => this.refresh()),
			onDidChangeCurrentProject((change) => {
				this.watchProject(change.current);
				this.refresh();
				void this.refreshEdtProject();
			}),
			new vscode.Disposable(() => this.projectWatcher?.dispose())
		);
		void this.refreshEdtProject();
		this.watchProject(this.runtime.getWorkspaceRoot());
	}

	/** Следит за `.agt/infobase-links.json`, `.env*` и HEAD репозитория. */
	private watchProject(root: string | undefined): void {
		this.projectWatcher?.dispose();
		this.projectWatcher = undefined;
		if (root === undefined) {
			return;
		}
		const refresh = (): void => {
			this.refresh();
		};
		const watcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(root, '{.agt/infobase-links.json,.env,.env.*}')
		);
		this.projectWatcher = vscode.Disposable.from(
			watcher,
			watchGitHead(root, refresh),
			watcher.onDidCreate(refresh),
			watcher.onDidChange(refresh),
			watcher.onDidDelete(refresh)
		);
	}

	/** Формат активной конфигурации: у проекта EDT команды идут через 1cedtcli. */
	private async refreshEdtProject(): Promise<void> {
		const workspaceRoot = this.runtime.getWorkspaceRoot();
		let project: string | undefined;
		if (workspaceRoot) {
			const scope = await configurationScope(workspaceRoot);
			project = scope.configuration?.format === 'edt' ? edtProjectName(scope.configuration.dir) : undefined;
		}
		if (project !== this.edtProject) {
			this.edtProject = project;
			this.refresh();
		}
	}

	public refresh(): void {
		this._onDidChangeTreeData.fire();
	}

	public dispose(): void {
		for (const disposable of this.disposables) {
			disposable.dispose();
		}
	}

	/** Проект EDT: его исходники обрабатываются через 1cedtcli. */
	private edtItem(project: string): vscode.TreeItem {
		const installation = resolveEdt(readEdtSettings());
		return item(
			`1С:EDT: ${installation?.version ?? 'не найдена'}`,
			installation ? 'verified' : 'warning',
			installation
				? `Проект ${project} идёт через 1cedtcli.`
				: `Проект ${project} в формате 1С:EDT, а 1cedtcli не найдена: команды над исходниками не выполнятся.`,
			{ command: '1c-agy-tools.edt.projectInfo', title: 'Сведения о проекте' }
		);
	}

	getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
		return element;
	}

	/** Окружение: выбранное окружение, его файлы и имена переменных без значений. */
	private environmentItem(): vscode.TreeItem {
		const { id, files, variables } = this.runtime.activeEnvironment();
		const problem = this.runtime.environmentProblem();
		const names = Object.keys(variables);
		return item(
			`Окружение: ${environmentLabel(id, files)}`,
			problem ? 'warning' : 'variable-group',
			problem ?? (files.length > 0
				? `${files.join(', ')}${names.length > 0 ? `: ${names.join(', ')}` : ''}`
				: 'Переменные среды для всех запусков: файлы .env и .env.<имя>'),
			{ command: '1c-agy-tools.env.selectEnvironment', title: 'Выбрать окружение' }
		);
	}

	getChildren(): vscode.TreeItem[] {
		const summary = this.runtime.launchSummary();
		const problem = this.runtime.launchProblem();
		const ibText = summary.infobaseName ?? summary.connect ?? 'не выбрана';
		const platformVersion = summary.platformVersion ?? this.runtime.getEffectivePlatformVersion();

		const items: vscode.TreeItem[] = [
			item(
				`ИБ: ${ibText}`,
				problem ? 'warning' : 'database',
				problem ?? (summary.connect
					? `Подключение: ${summary.connect}. Нажмите, чтобы открыть редактор профиля (.agt/infobase-links.json и .env).`
					: 'Открыть редактор привязок ИБ и .env'),
				{ command: '1c-agy-tools.env.openProfileEditor', title: 'Редактор профиля' }
			),
			...(this.edtProject ? [this.edtItem(this.edtProject)] : []),
			this.environmentItem(),
			item(
				`Платформа: ${platformVersion ?? 'авто'}`,
				'versions',
				platformVersion
					? `Эффективная версия платформы: ${platformVersion}`
					: 'Версия платформы не зафиксирована — будет выбрана автоматически.',
				{ command: '1c-agy-tools.env.openProfileEditor', title: 'Настроить платформу' }
			),
		];
		return items;
	}
}
