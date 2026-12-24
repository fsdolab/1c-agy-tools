/**
 * Поставщик задач VS Code для пайплайнов проекта (`type: "1c-pipeline"`).
 *
 * Позволяет запускать цепочки из `.agt/pipelines.json` через «Tasks: Run Task»
 * и составные задачи `tasks.json`.
 *
 * @module features/pipelines/pipelineTaskRunner
 */

import * as vscode from 'vscode';
import { readPipelines, stepsWord } from '../../shared/pipelines/pipelineEngine';
import {
	currentRoot,
	runWithProject,
	workspaceFolderOf,
} from '../../shared/workspace/activeProjectState';
import { taskProjectRoot } from '../tasks/platformTask';

/** Тип задачи пайплайна в `tasks.json`. */
export const PIPELINE_TASK_TYPE = '1c-pipeline';

/** Описание задачи пайплайна. */
export interface PipelineTaskDefinition extends vscode.TaskDefinition {
	type: typeof PIPELINE_TASK_TYPE;
	pipeline: string;
	profile?: string;
	environment?: string;
	project?: string;
}

/** Создаёт задачу VS Code для запуска выбранного пайплайна. */
export function buildPipelineTask(
	root: string,
	pipelineId: string,
	label: string,
	detail?: string,
	definition?: PipelineTaskDefinition
): vscode.Task {
	const task = new vscode.Task(
		definition ?? { type: PIPELINE_TASK_TYPE, pipeline: pipelineId, project: root },
		workspaceFolderOf(root) ?? vscode.TaskScope.Workspace,
		label,
		'1C-AGY Tools',
		new vscode.CustomExecution(async () => new PipelineExecutionTerminal(pipelineId, root, definition))
	);
	task.detail = detail;
	return task;
}

class PipelineExecutionTerminal implements vscode.Pseudoterminal {
	private readonly writeEmitter = new vscode.EventEmitter<string>();
	private readonly closeEmitter = new vscode.EventEmitter<number>();

	readonly onDidWrite = this.writeEmitter.event;
	readonly onDidClose = this.closeEmitter.event;

	constructor(
		private readonly pipelineId: string,
		private readonly root: string,
		private readonly definition?: PipelineTaskDefinition
	) {}

	async open(): Promise<void> {
		this.writeEmitter.fire(`Пайплайн «${this.pipelineId}»\r\n`);
		const result = (await runWithProject(this.root, () =>
			vscode.commands.executeCommand('1c-agy-tools.pipelines.run', {
				pipeline: this.pipelineId,
				profile: this.definition?.profile,
				environment: this.definition?.environment,
				wait: true,
			})
		)) as { success?: boolean; stdout?: string; stderr?: string } | undefined;

		const report = (result?.stdout ?? '').split('\n').join('\r\n');
		if (report !== '') {
			this.writeEmitter.fire(`${report}\r\n`);
		}
		if (result?.stderr) {
			this.writeEmitter.fire(`${result.stderr}\r\n`);
		}
		this.closeEmitter.fire(result?.success === true ? 0 : 1);
	}

	close(): void {
		this.closeEmitter.fire(0);
	}
}

/** Провайдер задач VS Code для сохранённых пайплайнов проекта. */
export class PipelineTaskProvider implements vscode.TaskProvider {
	static register(): vscode.Disposable {
		return vscode.tasks.registerTaskProvider(PIPELINE_TASK_TYPE, new PipelineTaskProvider());
	}

	async provideTasks(): Promise<vscode.Task[]> {
		const root = currentRoot();
		if (root === undefined) {
			return [];
		}
		const pipelines = await readPipelines(root);
		return pipelines.map((pipeline) =>
			buildPipelineTask(
				root,
				pipeline.id,
				pipeline.name,
				pipeline.description ?? `${pipeline.nodes.length} ${stepsWord(pipeline.nodes.length)}`
			)
		);
	}

	resolveTask(task: vscode.Task): vscode.Task | undefined {
		const definition = task.definition as PipelineTaskDefinition;
		const root = taskProjectRoot(task.scope, definition.project);
		if (root === undefined || typeof definition.pipeline !== 'string' || definition.pipeline === '') {
			return undefined;
		}
		return buildPipelineTask(root, definition.pipeline, task.name, task.detail, definition);
	}
}
