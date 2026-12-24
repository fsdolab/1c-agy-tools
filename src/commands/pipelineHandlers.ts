/**
 * Функциональные обработчики команд пайплайнов (запуск графа, редактор, шаблоны) (`0 *Sync(`).
 *
 * @module commands/pipelineHandlers
 */

import { exec } from 'node:child_process';
import * as vscode from 'vscode';
import { PIPELINE_EDITOR_VIEW_TYPE, PipelineStudioProvider } from '../features/pipelines/pipelineStudioProvider';
import { withGroupedFinishSignals } from '../features/tasks/taskSignalManager';
import { commandSupportsWait, commandTitle } from '../shared/pipelineCommandCatalog';
import {
	editorLaunchUse,
	emitPipelineRunEvent,
	formatRunSummary,
	mergePipelineTemplates,
	mergeSummary,
	missingLaunchReferences,
	type NodeExecutionResult,
	nodeLabel,
	nodeLaunchSelection,
	type NodeOutcome,
	type Pipeline,
	type PipelineNode,
	type PipelineRunResult,
	PIPELINES_FILE_REL_PATH,
	pipelinesFilePath,
	readPipelines,
	readPipelineTemplates,
	runPipeline,
	stepErrorLine,
	stepOutputTail,
	stepsWord,
	validatePipeline,
	writePipelines,
} from '../shared/pipelines/pipelineEngine';
import { BASE_DOTENV_FILE, environmentLabel } from '../shared/runtime/envConfigStore';
import {
	type CommandExecutionOptions,
	type LaunchSelection,
	runWithLaunchSelection,
	type StructuredCommandResult,
} from '../shared/runtime/executionContracts';
import { logger, notifyQuiet } from '../shared/runtime/structuredLogger';
import {
	showWorkspaceRequired,
	untrustedWorkspaceBlocks,
	WORKSPACE_TRUST_REQUIRED,
} from '../shared/workspace/projectContextAdapter';
import {
	commandError,
	type CommandContext,
	createCommandContext,
	ensureProjectCwd,
	ensureWorkspace,
	rejectIfWait,
} from './commandExecutor';

const log = logger.scope('pipelines');

const SHELL_OUTPUT_LIMIT = 2_000;
const STEP_OUTPUT_LIMIT = 20_000;
const SHELL_ENCODING_PREFIX = process.platform === 'win32' ? 'chcp 65001 >nul && ' : '';

const activePipelines = new Set<string>();

async function resolvePipelineChoice(
	pipelines: Pipeline[],
	opts?: CommandExecutionOptions
): Promise<Pipeline | undefined> {
	const requested = opts?.pipeline?.trim();
	if (requested) {
		const lowered = requested.toLowerCase();
		return pipelines.find((item) => item.id.toLowerCase() === lowered || item.name.toLowerCase() === lowered);
	}
	if (opts?.wait === true) {
		return undefined;
	}
	const picked = await vscode.window.showQuickPick(
		pipelines.map((item) => ({
			label: item.name,
			description: `${item.nodes.length} ${stepsWord(item.nodes.length)}`,
			detail: item.description,
			pipeline: item,
		})),
		{ title: 'Запустить пайплайн', placeHolder: 'Выберите цепочку шагов' }
	);
	return picked?.pipeline;
}

function resolveRunLaunchSelection(
	ctx: CommandContext,
	opts: CommandExecutionOptions | undefined
): LaunchSelection | { problem: string } {
	const selection: LaunchSelection = {};
	if (opts?.environment !== undefined) {
		const query = opts.environment.trim().toLowerCase();
		const environments = ctx.runtime.discoverEnvironments();
		const found = environments.find(
			(candidate) =>
				candidate.id.toLowerCase() === query || `${BASE_DOTENV_FILE}.${candidate.id}`.toLowerCase() === query
		);
		if (query !== '' && !found) {
			const available = environments.map((candidate) => candidate.id).join(', ') || 'нет ни одного';
			return { problem: `Окружение «${opts.environment}» не найдено. Доступные окружения: ${available}.` };
		}
		selection.environment = found?.id ?? null;
	}
	return selection;
}

function logStepOutput(label: string, output: string): void {
	const tail = stepOutputTail(output, STEP_OUTPUT_LIMIT);
	if (tail === undefined) {
		return;
	}
	log.info(`Вывод шага «${label}»:\n${tail}`);
}

function lastNonEmptyLine(text: string): string | undefined {
	return text
		.split(/\r?\n/)
		.filter((line) => line.trim() !== '')
		.pop();
}

function shortStepError(result: StructuredCommandResult): string {
	const source = result.stderr.trim() || result.stdout.trim();
	return lastNonEmptyLine(source) ?? `код возврата ${result.exitCode}`;
}

async function runExtensionNode(
	node: PipelineNode,
	opts?: CommandExecutionOptions
): Promise<NodeExecutionResult> {
	if (node.command === undefined) {
		return { success: false, message: 'у шага не задана команда' };
	}
	const nodeOptions = { ...(node.options ?? {}) } as CommandExecutionOptions;
	if (opts?.projectPath !== undefined && nodeOptions.projectPath === undefined) {
		nodeOptions.projectPath = opts.projectPath;
	}
	if (!commandSupportsWait(node.command)) {
		await vscode.commands.executeCommand(node.command, nodeOptions);
		return { success: true };
	}
	const result = (await vscode.commands.executeCommand(node.command, {
		...nodeOptions,
		wait: true,
	})) as StructuredCommandResult | undefined;
	if (!result) {
		return { success: true };
	}
	logStepOutput(nodeLabel(node, commandTitle), `${result.stdout ?? ''}\n${result.stderr ?? ''}`);
	return {
		success: result.success,
		exitCode: result.exitCode,
		message: result.success ? undefined : shortStepError(result),
	};
}

async function runShellNode(
	ctx: CommandContext,
	node: PipelineNode,
	cwd: string
): Promise<NodeExecutionResult> {
	const script = node.script?.trim();
	if (!script) {
		return { success: false, message: 'у шага не задана команда оболочки' };
	}
	if (untrustedWorkspaceBlocks(`шаг цепочки: ${script}`)) {
		return { success: false, message: WORKSPACE_TRUST_REQUIRED };
	}
	const command = `${SHELL_ENCODING_PREFIX}${script}`;
	return new Promise<NodeExecutionResult>((resolve) => {
		exec(
			command,
			{
				cwd,
				env: ctx.runtime.launchEnv(),
				windowsHide: true,
				maxBuffer: 10 * 1024 * 1024,
				...(node.timeout !== undefined ? { timeout: node.timeout * 1000 } : {}),
			},
			(error, stdout, stderr) => {
				const output = `${stdout}${stderr}`.trim();
				logStepOutput(nodeLabel(node, commandTitle), output);
				if (!error) {
					log.info(`Команда оболочки завершилась: ${script}`);
					resolve({ success: true, exitCode: 0 });
					return;
				}
				const exitCode = typeof error.code === 'number' ? error.code : 1;
				const tail = output.slice(-SHELL_OUTPUT_LIMIT);
				log.warn(`Команда оболочки упала (${exitCode}): ${script}\n${tail}`);
				resolve({
					success: false,
					exitCode,
					message: stepErrorLine(tail) ?? `код возврата ${exitCode}`,
				});
			}
		);
	});
}

async function runConfirmNode(node: PipelineNode, opts?: CommandExecutionOptions): Promise<NodeExecutionResult> {
	const message = node.message ?? 'Продолжить выполнение пайплайна?';
	if (opts?.wait === true) {
		return { success: false, message: `шаг ждёт подтверждения: ${message}` };
	}
	const answer = await vscode.window.showInformationMessage(message, { modal: true }, 'Продолжить');
	return answer === 'Продолжить'
		? { success: true }
		: { success: false, message: 'продолжение не подтверждено' };
}

async function executeGraph(
	ctx: CommandContext,
	pipeline: Pipeline,
	workspaceRoot: string,
	run: LaunchSelection,
	opts?: CommandExecutionOptions
): Promise<PipelineRunResult> {
	log.info(`Пайплайн «${pipeline.name}»: старт, шагов ${pipeline.nodes.length}`);
	const execute = async (node: PipelineNode): Promise<NodeExecutionResult> =>
		runWithLaunchSelection(nodeLaunchSelection(pipeline, node, run), () => {
			if (node.type === 'shell') {
				return runShellNode(ctx, node, workspaceRoot);
			}
			if (node.type === 'confirm') {
				return runConfirmNode(node, opts);
			}
			return runExtensionNode(node, opts);
		});

	const observer = {
		onNodeStart: (node: PipelineNode, number: number): void => {
			emitPipelineRunEvent({ kind: 'nodeStart', pipelineId: pipeline.id, nodeId: node.id, number });
		},
		onNodeRetry: (node: PipelineNode, attempt: number): void => {
			log.warn(`Шаг «${nodeLabel(node, commandTitle)}» упал, попытка ${attempt + 1}`);
		},
		onNodeFinish: (outcome: NodeOutcome): void => {
			emitPipelineRunEvent({ kind: 'nodeFinish', pipelineId: pipeline.id, outcome });
			const statusText = outcome.status === 'ok' ? 'выполнен' : 'ошибка';
			const attemptsText = outcome.attempts ? `, попыток ${outcome.attempts}` : '';
			log.info(
				`Шаг ${outcome.number}. ${outcome.label}: ${statusText} за ${outcome.durationMs} мс${attemptsText}` +
					(outcome.message ? ` - ${outcome.message}` : '')
			);
		},
	};

	if (opts?.wait === true) {
		return withGroupedFinishSignals(
			`Пайплайн «${pipeline.name}»`,
			() => runPipeline(pipeline, execute, observer, commandTitle),
			(result) => result.success
		);
	}

	const withProgress = async (): Promise<PipelineRunResult> =>
		vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `Пайплайн «${pipeline.name}»`,
				cancellable: true,
			},
			async (progress, token) =>
				runPipeline(
					pipeline,
					execute,
					{
						...observer,
						onNodeStart: (node, number) => {
							observer.onNodeStart(node, number);
							progress.report({ message: `${number}. ${nodeLabel(node, commandTitle)}` });
						},
						isCancelled: () => token.isCancellationRequested,
					},
					commandTitle
				)
		);

	return withGroupedFinishSignals(`Пайплайн «${pipeline.name}»`, withProgress, (result) => result.success);
}

function firstFailureMessage(result: PipelineRunResult): string {
	const failed = result.nodes.find((node) => node.status === 'failed');
	if (!failed) {
		return result.cancelled ? 'Прогон отменён' : 'Прогон прерван';
	}
	return `Шаг ${failed.number}. ${failed.label}: ${failed.message ?? 'завершился с ошибкой'}`;
}

function reportPipelineResult(result: PipelineRunResult): void {
	log.info(`${formatRunSummary(result)}\nВсего: ${(result.durationMs / 1000).toFixed(1)} с`);
	if (result.cancelled) {
		notifyQuiet(`Пайплайн «${result.pipelineName}» отменён`);
		return;
	}
	if (result.success) {
		notifyQuiet(`Пайплайн «${result.pipelineName}» выполнен`);
		return;
	}
	const failed = result.nodes.find((node) => node.status === 'failed');
	const where = failed ? `шаг ${failed.number}. ${failed.label}` : 'прогон прерван';
	void vscode.window
		.showErrorMessage(`Пайплайн «${result.pipelineName}»: ${where}`, 'Показать журнал')
		.then((choice) => {
			if (choice === 'Показать журнал') {
				logger.show();
			}
		});
}

async function pickRunEnvironment(ctx: CommandContext, title: string): Promise<{ value?: string } | undefined> {
	const editor = ctx.runtime.activeEnvironment();
	const baseFiles = runWithLaunchSelection({ environment: null }, () => ctx.runtime.activeEnvironment().files);
	const items: Array<vscode.QuickPickItem & { choice: { value?: string } }> = [
		{ label: 'Как выбрано в редакторе', description: environmentLabel(editor.id, editor.files), choice: {} },
		{ label: environmentLabel(undefined, baseFiles), description: baseFiles.join(', '), choice: { value: '' } },
		...ctx.runtime.discoverEnvironments().map((environment) => ({
			label: environment.id,
			description: environment.files.join(', '),
			choice: { value: environment.id },
		})),
	];
	const picked = await vscode.window.showQuickPick(items, {
		title: `${title}: окружение`,
		placeHolder: 'Окружение',
		ignoreFocusOut: true,
	});
	return picked?.choice;
}

async function ensurePipelinesFile(ctx: CommandContext): Promise<vscode.Uri | undefined> {
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return undefined;
	}
	const uri = vscode.Uri.file(pipelinesFilePath(workspaceRoot));
	try {
		await vscode.workspace.fs.stat(uri);
	} catch {
		await writePipelines(workspaceRoot, []);
		log.info(`Создан ${PIPELINES_FILE_REL_PATH}`);
	}
	return uri;
}

function showInfo(message: string): undefined {
	void vscode.window.showInformationMessage(message);
	return undefined;
}

function showWarning(message: string): undefined {
	void vscode.window.showWarningMessage(message);
	return undefined;
}

/** Запускает пайплайн проекта. */
export async function runPipelineCommand(
	source?: CommandExecutionOptions | { pipelineId?: string }
): Promise<StructuredCommandResult | void> {
	const opts: CommandExecutionOptions | undefined =
		source !== undefined && 'pipelineId' in source
			? { pipeline: source.pipelineId }
			: (source as CommandExecutionOptions | undefined);
	const ctx = createCommandContext(undefined, opts);
	const workspaceRoot = ensureProjectCwd(ctx);
	if (!workspaceRoot) {
		if (opts?.wait === true) {
			return commandError('Откройте рабочую область для работы с проектом');
		}
		showWorkspaceRequired();
		return undefined;
	}

	const pipelines = await readPipelines(workspaceRoot);
	if (pipelines.length === 0) {
		const message = `Пайплайнов нет: ${PIPELINES_FILE_REL_PATH} пуст или отсутствует`;
		return rejectIfWait(opts, message) ?? showInfo(message);
	}

	const pipeline = await resolvePipelineChoice(pipelines, opts);
	if (!pipeline) {
		if (opts?.wait === true) {
			return commandError(`Пайплайн не найден. Доступны: ${pipelines.map((item) => item.id).join(', ')}`);
		}
		if (!opts?.pipeline?.trim()) {
			return undefined;
		}
		return showWarning(
			`Пайплайн не найден в проекте. Доступны: ${pipelines.map((item) => item.name).join(', ')}`
		);
	}

	const environments = ctx.runtime.discoverEnvironments().map((environment) => environment.id);
	const missingEnvironments = missingLaunchReferences(pipeline, [], environments).filter((msg) =>
		msg.startsWith('окружения')
	);
	const problems = [...validatePipeline(pipeline), ...missingEnvironments];
	if (problems.length > 0) {
		const message = `Пайплайн «${pipeline.name}»: ${problems.join('; ')}`;
		return rejectIfWait(opts, message) ?? showWarning(message);
	}

	const run = resolveRunLaunchSelection(ctx, opts);
	if ('problem' in run) {
		return rejectIfWait(opts, run.problem) ?? showWarning(run.problem);
	}

	const editorEnvironment = editorLaunchUse(pipeline).environment && run.environment === undefined;
	const environmentProblem = editorEnvironment ? ctx.runtime.environmentProblem() : undefined;
	if (environmentProblem) {
		if (opts?.wait === true) {
			return commandError(environmentProblem);
		}
		void ctx.runtime.offerLaunchFix(environmentProblem);
		return undefined;
	}

	if (activePipelines.has(pipeline.id)) {
		const message = `Пайплайн «${pipeline.name}» уже выполняется`;
		return rejectIfWait(opts, message) ?? showInfo(message);
	}

	activePipelines.add(pipeline.id);
	let result: PipelineRunResult;
	try {
		emitPipelineRunEvent({ kind: 'start', pipelineId: pipeline.id });
		result = await executeGraph(ctx, pipeline, workspaceRoot, run, opts);
	} finally {
		activePipelines.delete(pipeline.id);
	}

	emitPipelineRunEvent({
		kind: 'finish',
		pipelineId: pipeline.id,
		success: result.success,
		cancelled: result.cancelled,
		nodes: result.nodes,
		durationMs: result.durationMs,
	});

	if (opts?.wait === true) {
		return {
			success: result.success,
			exitCode: result.success ? 0 : 1,
			stdout: formatRunSummary(result),
			stderr: result.success ? '' : firstFailureMessage(result),
		};
	}
	reportPipelineResult(result);
	return undefined;
}

/** Запускает пайплайн с явным выбором окружения на один прогон. */
export async function runPipelineWithOptions(source?: { pipelineId?: string }): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureProjectCwd(ctx);
	if (!workspaceRoot) {
		showWorkspaceRequired();
		return;
	}
	const pipelines = await readPipelines(workspaceRoot);
	if (pipelines.length === 0) {
		showInfo(`Пайплайнов нет: ${PIPELINES_FILE_REL_PATH} пуст или отсутствует`);
		return;
	}
	const pipeline = await resolvePipelineChoice(pipelines, { pipeline: source?.pipelineId });
	if (!pipeline) {
		return;
	}
	const use = editorLaunchUse(pipeline);
	if (!use.environment) {
		void vscode.window.showInformationMessage(`Окружение шагов задано в пайплайне «${pipeline.name}»`);
	}
	const title = `Запустить «${pipeline.name}»`;
	const environment = use.environment ? await pickRunEnvironment(ctx, title) : {};
	if (!environment) {
		return;
	}
	await runPipelineCommand({ pipeline: pipeline.id, environment: environment.value });
}

/** Открывает `.agt/pipelines.json` в Studio-редакторе пайплайнов. */
export async function openPipelineEditor(pipelineId?: string): Promise<void> {
	const ctx = createCommandContext();
	const uri = await ensurePipelinesFile(ctx);
	if (!uri) {
		return;
	}
	await vscode.commands.executeCommand('vscode.openWith', uri, PIPELINE_EDITOR_VIEW_TYPE);
	if (typeof pipelineId === 'string' && pipelineId !== '') {
		PipelineStudioProvider.revealPipeline(pipelineId);
	}
}

/** Добавляет или обновляет типовые пайплайны из поставки расширения. */
export async function addPipelineTemplates(): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return;
	}
	const extensionPath = ctx.runtime.getExtensionPath();
	if (!extensionPath) {
		void vscode.window.showErrorMessage('Не удалось определить каталог расширения');
		return;
	}
	const templates = await readPipelineTemplates(extensionPath);
	if (templates.length === 0) {
		void vscode.window.showWarningMessage('Типовые пайплайны не найдены');
		return;
	}
	const existing = await readPipelines(workspaceRoot);
	const existingIds = new Set(existing.map((pipeline) => pipeline.id));
	const picked = await vscode.window.showQuickPick(
		templates.map((template) => ({
			label: template.name,
			description: existingIds.has(template.id) ? 'уже есть, будет обновлена' : undefined,
			picked: true,
			template,
		})),
		{
			canPickMany: true,
			title: 'Типовые пайплайны',
			placeHolder: 'Отметьте цепочки, которые добавить в проект',
		}
	);
	if (!picked || picked.length === 0) {
		return;
	}

	const result = mergePipelineTemplates(existing, picked.map((item) => item.template));
	await writePipelines(workspaceRoot, result.pipelines);
	const names = new Map(templates.map((template) => [template.id, template.name]));
	const summary = mergeSummary(result, names);
	log.info(summary);
	notifyQuiet(summary);
}
