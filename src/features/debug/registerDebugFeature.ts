import * as vscode from 'vscode';
import * as onecDebugTargets from './debugTargets';
import {
	OnecDebugConfigurationProvoider,
	debugConfigurationRoot,
	watchTargetTypesChanged,
} from './debugConfigurations';
import { logger } from '../../shared/logger';
import { registerBslBreakpointNormalizer } from './bslBreakpoints';
import { DEBUG_TYPE } from './debugConstants';
import { openDebugEvaluatePanel, openDebugVariableInspector } from './debugEvaluatePanel';
import { createDebugSnapshotManager, type DebugSnapshotManager } from './debugSnapshot';
import { createNativeDebugAdapterDescriptor, getActiveNativeDebugSession } from './nativeDebugAdapterFactory';
import { registerMeasureFeature } from './measure';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { runWithProject } from '../../shared/workspaceProjects';

const log = logger.scope('dap');

/**
 * Фабрика дескриптора DAP для встроенного in-process TypeScript RDBG-движка (`vscode.DebugAdapterInlineImplementation`).
 */
class OnecDebugAdapterDescriptorFactory implements vscode.DebugAdapterDescriptorFactory {
	constructor(private readonly context: vscode.ExtensionContext) {}

	async createDebugAdapterDescriptor(session: vscode.DebugSession): Promise<vscode.DebugAdapterDescriptor> {
		const root = debugConfigurationRoot(session.workspaceFolder, session.configuration);
		// Платформу запускает адаптер: окружение проекта она наследует от него
		let env: Record<string, string> = process.env as Record<string, string>;
		try {
			env = runWithProject(root, () => ProjectRuntimeContext.getInstance(this.context).activeEnvironment().variables);
		} catch {
			// Без активного окружения проекта используем текущее окружение процесса
		}

		log.info('запуск встроенного нативного отладчика 1C-AGY (inline RDBG)');
		return createNativeDebugAdapterDescriptor(session, root, env);
	}
}

/**
 * Отслеживает жизненный цикл сессии отладки (остановки для снимков состояния и ошибки адаптера).
 */
class OnecDebugAdapterTrackerFactory implements vscode.DebugAdapterTrackerFactory {
	constructor(private readonly snapshotManager: DebugSnapshotManager) {}

	createDebugAdapterTracker(session: vscode.DebugSession): vscode.DebugAdapterTracker {
		const snapshotManager = this.snapshotManager;
		return {
			onDidSendMessage(message: unknown) {
				const msg = message as { type?: string; event?: string; body?: unknown } | undefined;
				if (msg?.type === 'event' && msg.event === 'stopped') {
					void snapshotManager.onStopped(session, msg.body);
				}
			},
			onError(error: Error) {
				const message = `Ошибка отладчика: ${error.message}`;
				log.error(message);
				void vscode.window.showErrorMessage(`${message}. Подробности в панели Output, канал 1C-AGY Tools.`);
			},
		};
	}
}

/**
 * Регистрирует интеграцию DAP 1С и обновление debug targets.
 */
export function registerDebugFeature(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.debug.registerDebugConfigurationProvider(
			DEBUG_TYPE,
			new OnecDebugConfigurationProvoider(ProjectRuntimeContext.getInstance(context)),
			vscode.DebugConfigurationProviderTriggerKind.Initial
		)
	);
	context.subscriptions.push(
		vscode.debug.registerDebugAdapterDescriptorFactory(
			DEBUG_TYPE,
			new OnecDebugAdapterDescriptorFactory(context)
		)
	);
	const snapshotManager = createDebugSnapshotManager(context, getActiveNativeDebugSession);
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
	onecDebugTargets.init(context);
}
