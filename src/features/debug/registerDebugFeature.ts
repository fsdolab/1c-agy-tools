import * as path from 'node:path';
import * as vscode from 'vscode';
import * as onecDebugTargets from './debugTargets';
import {
	OnecDebugConfigurationProvoider,
	debugConfigurationRoot,
	watchTargetTypesChanged,
} from './debugConfigurations';
import {
	checkOnecDebugAdapterUpdateInBackground,
	ensureOnecDebugAdapter,
} from './onecDebugAdapterBootstrap';
import { logger } from '../../shared/logger';
import { registerBslBreakpointNormalizer } from './bslBreakpoints';
import { DEBUG_TYPE } from './debugConstants';
import { openDebugEvaluatePanel, openDebugVariableInspector } from './debugEvaluatePanel';
import { createDebugSnapshotManager, type DebugSnapshotManager } from './debugSnapshot';
import { registerMeasureFeature } from './measure';
import { VRunnerManager } from '../../shared/vrunnerManager';
import { offerGithubTokenOnRateLimit } from '../../shared/githubToken';
import { runWithProject } from '../../shared/workspaceProjects';

const log = logger.scope('dap');

/**
 * Фабрика дескриптора DAP: скачивает onec-debug-adapter в рантайме через единый загрузчик релизов и запускает его
 * через dotnet. Переопределяет статический `program` из package.json — адаптер больше не бандлится в VSIX.
 */
class OnecDebugAdapterDescriptorFactory implements vscode.DebugAdapterDescriptorFactory {
	constructor(private readonly context: vscode.ExtensionContext) {}

	async createDebugAdapterDescriptor(session: vscode.DebugSession): Promise<vscode.DebugAdapterDescriptor> {
		const root = debugConfigurationRoot(session.workspaceFolder, session.configuration);
		let runtime;
		try {
			runtime = await ensureOnecDebugAdapter(this.context, root);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			log.error(`не удалось подготовить адаптер отладки: ${message}`);
			await offerGithubTokenOnRateLimit(message);
			throw error;
		}
		const cwd = runtime.args[0]
			? path.dirname(runtime.args[0])
			: path.dirname(runtime.command);
		// Платформу запускает адаптер: окружение проекта она наследует от него (vrunner опционален)
		let env: Record<string, string> = process.env as Record<string, string>;
		try {
			env = runWithProject(root, () => VRunnerManager.getInstance(this.context).activeEnvironment().variables);
		} catch {
			// Без настроенного профиля vrunner используем текущее окружение процесса
		}
		return new vscode.DebugAdapterExecutable(runtime.command, runtime.args, { cwd, env });
	}
}

/** Куда смотреть за подробностями; добавляется к уведомлениям о проблемах адаптера. */
const ADAPTER_FAILURE_HINT = 'Подробности в панели Output, канал 1C-AGY Tools.';

/**
 * Текст об аварийном завершении процесса адаптера; undefined, если адаптер завершился штатно
 * или сессию остановили кнопкой (канал stdio закрывается, процесс часто выходит с кодом 1).
 */
export function adapterExitMessage(
	code?: number,
	signal?: string,
	sessionStopping = false
): string | undefined {
	if (code === 0) {
		return undefined;
	}
	if (sessionStopping && (code === 1 || code === undefined)) {
		return undefined;
	}
	const reason = code === undefined ? `сигнал ${signal ?? 'неизвестен'}` : `код возврата ${code}`;
	return `процесс адаптера отладки завершился аварийно: ${reason}`;
}

/** Ошибки канала stdio, которые VS Code даёт при штатной остановке сессии. */
export function isAdapterShutdownNoise(error: Error): boolean {
	const message = error.message.toLowerCase();
	return (
		message === 'read error' ||
		message.includes('epipe') ||
		message.includes('eof') ||
		message.includes('broken pipe')
	);
}

/**
 * Отслеживает жизненный цикл процесса адаптера. Без этого аварийное завершение адаптера выглядит как
 * молчаливое закрытие сессии: панель отладки исчезает, консоль отладки пуста, в Output ничего нет.
 * Остановку кнопкой не показываем как аварию: клиент закрывает pipe раньше ответа disconnect.
 */
class OnecDebugAdapterTrackerFactory implements vscode.DebugAdapterTrackerFactory {
	constructor(private readonly snapshotManager: DebugSnapshotManager) {}

	createDebugAdapterTracker(session: vscode.DebugSession): vscode.DebugAdapterTracker {
		let sessionStopping = false;
		const snapshotManager = this.snapshotManager;
		return {
			onWillStopSession() {
				sessionStopping = true;
			},
			onDidSendMessage(message: unknown) {
				const msg = message as { type?: string; event?: string; body?: unknown } | undefined;
				if (msg?.type === 'event' && msg.event === 'stopped') {
					void snapshotManager.onStopped(session, msg.body);
				}
			},
			onError(error: Error) {
				if (isAdapterShutdownNoise(error)) {
					// VS Code шлёт это при любом закрытии stdout адаптера, часто раньше onWillStopSession.
					log.debug(`канал адаптера закрыт: ${error.message}`);
					return;
				}
				const message = `ошибка процесса адаптера отладки: ${error.message}`;
				log.error(message);
				void vscode.window.showErrorMessage(`${capitalize(message)}. ${ADAPTER_FAILURE_HINT}`);
			},
			onExit(code: number | undefined, signal: string | undefined) {
				const message = adapterExitMessage(code, signal, sessionStopping);
				if (!message) {
					return;
				}
				log.error(message);
				void vscode.window.showErrorMessage(`${capitalize(message)}. ${ADAPTER_FAILURE_HINT}`);
			},
		};
	}
}

function capitalize(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Регистрирует интеграцию DAP 1С и обновление debug targets.
 */
export function registerDebugFeature(context: vscode.ExtensionContext): void {
	vscode.debug.registerDebugConfigurationProvider(
		DEBUG_TYPE,
		new OnecDebugConfigurationProvoider(VRunnerManager.getInstance(context))
	);
	context.subscriptions.push(
		vscode.debug.registerDebugAdapterDescriptorFactory(
			DEBUG_TYPE,
			new OnecDebugAdapterDescriptorFactory(context)
		)
	);
	const snapshotManager = createDebugSnapshotManager(context);
	context.subscriptions.push(snapshotManager);
	context.subscriptions.push(
		vscode.debug.registerDebugAdapterTrackerFactory(
			DEBUG_TYPE,
			new OnecDebugAdapterTrackerFactory(snapshotManager)
		)
	);
	watchTargetTypesChanged(context);
	context.subscriptions.push(
		vscode.debug.onDidStartDebugSession((session) => {
			if (session.type === DEBUG_TYPE) {
				log.info(`сессия отладки запущена: ${session.name}`);
				onecDebugTargets.updateDebugTargets(session);
			}
		})
	);
	context.subscriptions.push(
		vscode.debug.onDidTerminateDebugSession((session) => {
			if (session.type === DEBUG_TYPE) {
				log.info(`сессия отладки завершена: ${session.name}`);
				onecDebugTargets.clearDebugTargets();
			}
		})
	);
	context.subscriptions.push(
		vscode.debug.onDidReceiveDebugSessionCustomEvent((ev) => {
			if (ev.event === 'DebugTargetsUpdated') {
				onecDebugTargets.updateDebugTargets(ev.session);
			} else if (ev.event === 'AdapterLog') {
				// Диагностика DAP-адаптера — в общий Output-канал, как остальные логи расширения.
				log.debug((ev.body as { message?: string })?.message ?? '');
			}
		})
	);
	context.subscriptions.push(
		vscode.commands.registerCommand(
			'1c-agy-tools.debug.showVariableInWindow',
			(arg?: unknown) => openDebugVariableInspector(context, arg)
		),
		vscode.commands.registerCommand(
			'1c-agy-tools.debug.evaluateExpression',
			() => {
				const editor = vscode.window.activeTextEditor;
				const selectedText =
					editor && !editor.selection.isEmpty
						? editor.document.getText(editor.selection).trim()
						: undefined;
				return openDebugEvaluatePanel(context, selectedText || undefined);
			}
		),
		vscode.commands.registerCommand(
			'1c-agy-tools.debug.copyAgentSnapshot',
			() => snapshotManager.copyLatestSnapshot()
		)
	);
	registerBslBreakpointNormalizer(context);
	registerMeasureFeature(context);
	checkOnecDebugAdapterUpdateInBackground(context);
	onecDebugTargets.init(context);
}
