/**
 * Хост подсистемы отладки 1С: провайдер конфигураций, нативный RDBG-адаптер,
 * нормализатор точек останова `.bsl`, снимки стека, цели отладки, инспектор и замер.
 *
 * @module debug/native/debugFeatureHost
 */

import * as vscode from 'vscode';
import { ProjectRuntimeContext } from '../../../shared/projectRuntimeContext';
import { logger } from '../../../shared/runtime/structuredLogger';
import { runWithProject } from '../../../shared/workspace/activeProjectState';
import { DEBUG_TYPE } from '../debugConstants';
import { openDebugEvaluatePanel, openDebugVariableInspector } from '../debugEvaluatePanel';
import { createDebugSnapshotManager, type DebugSnapshotManager } from '../debugSnapshot';
import { createNativeDebugAdapterDescriptor, getActiveNativeDebugSession } from '../nativeDebugAdapterFactory';
import {
	debugConfigurationRoot,
	OnecDebugConfigurationProvoider,
	watchTargetTypesChanged,
} from './core/debugLaunchConfig';
import * as debugTargets from './core/debugTargetResolver';
import { adjustExecutableLine } from './metadata/bslLineAnalyzer';
import { registerMeasureFeature } from './ui/debugMeasureSession';

const dapLog = logger.scope('dap');

class InlineRdbgDescriptorFactory implements vscode.DebugAdapterDescriptorFactory {
	constructor(private readonly context: vscode.ExtensionContext) {}

	createDebugAdapterDescriptor(session: vscode.DebugSession): vscode.DebugAdapterDescriptor {
		const root = debugConfigurationRoot(session.workspaceFolder, session.configuration);
		let env: Record<string, string> = process.env as Record<string, string>;
		try {
			env = runWithProject(
				root,
				() => ProjectRuntimeContext.getInstance(this.context).activeEnvironment().variables
			);
		} catch {
			// Без активного окружения используем переменные процесса
		}

		dapLog.info('запуск встроенного нативного отладчика 1C-AGY (inline RDBG)');
		return createNativeDebugAdapterDescriptor(session, root, env);
	}
}

class InlineRdbgTrackerFactory implements vscode.DebugAdapterTrackerFactory {
	constructor(private readonly snapshots: DebugSnapshotManager) {}

	createDebugAdapterTracker(session: vscode.DebugSession): vscode.DebugAdapterTracker {
		const snapshots = this.snapshots;
		return {
			onDidSendMessage(message: unknown) {
				const msg = message as { type?: string; event?: string; body?: unknown } | undefined;
				if (msg?.type === 'event' && msg.event === 'stopped') {
					void snapshots.onStopped(session, msg.body);
				}
			},
			onError(error: Error) {
				const text = `Ошибка отладчика: ${error.message}`;
				dapLog.error(text);
				void vscode.window.showErrorMessage(`${text}. Подробности в панели Output, канал 1C-AGY Tools.`);
			},
		};
	}
}

function attachBslBreakpointNormalizer(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.debug.onDidChangeBreakpoints(async (event) => {
			const removals: vscode.Breakpoint[] = [];
			const additions: vscode.Breakpoint[] = [];
			for (const bp of event.added) {
				if (!(bp instanceof vscode.SourceBreakpoint)) {
					continue;
				}
				const uri = bp.location.uri;
				if (!uri.fsPath.toLowerCase().endsWith('.bsl')) {
					continue;
				}
				let doc: vscode.TextDocument;
				try {
					doc = await vscode.workspace.openTextDocument(uri);
				} catch {
					continue;
				}
				const line0 = bp.location.range.start.line;
				const lines = doc.getText().split(/\r?\n/);
				const adjusted0 = (adjustExecutableLine(lines, line0 + 1) ?? line0 + 1) - 1;
				if (adjusted0 === line0) {
					continue;
				}
				dapLog.debug(
					`точка ${vscode.workspace.asRelativePath(uri)}:${line0 + 1} перенесена на исполняемую строку ${adjusted0 + 1}`
				);
				removals.push(bp);
				const uriKey = uri.toString();
				const alreadyHas = vscode.debug.breakpoints.some(
					(other) =>
						other !== bp &&
						other instanceof vscode.SourceBreakpoint &&
						other.location.uri.toString() === uriKey &&
						other.location.range.start.line === adjusted0
				);
				if (!alreadyHas) {
					additions.push(
						new vscode.SourceBreakpoint(
							new vscode.Location(uri, new vscode.Position(adjusted0, 0)),
							bp.enabled,
							bp.condition,
							bp.hitCondition,
							bp.logMessage
						)
					);
				}
			}
			if (removals.length > 0) {
				vscode.debug.removeBreakpoints(removals);
				if (additions.length > 0) {
					vscode.debug.addBreakpoints(additions);
				}
			}
		})
	);
}

/** Регистрирует все компоненты подсистемы отладки 1С. */
export function registerDebugFeature(context: vscode.ExtensionContext): void {
	const snapshotManager = createDebugSnapshotManager(context, getActiveNativeDebugSession);

	context.subscriptions.push(
		snapshotManager,
		vscode.debug.registerDebugConfigurationProvider(
			DEBUG_TYPE,
			new OnecDebugConfigurationProvoider(ProjectRuntimeContext.getInstance(context)),
			vscode.DebugConfigurationProviderTriggerKind.Initial
		),
		vscode.debug.registerDebugAdapterDescriptorFactory(
			DEBUG_TYPE,
			new InlineRdbgDescriptorFactory(context)
		),
		vscode.debug.registerDebugAdapterTrackerFactory(
			DEBUG_TYPE,
			new InlineRdbgTrackerFactory(snapshotManager)
		),
		vscode.debug.onDidStartDebugSession((session) => {
			if (session.type === DEBUG_TYPE) {
				dapLog.info(`сессия отладки запущена: ${session.name}`);
				debugTargets.updateDebugTargets(session);
			}
		}),
		vscode.debug.onDidTerminateDebugSession((session) => {
			if (session.type === DEBUG_TYPE) {
				dapLog.info(`сессия отладки завершена: ${session.name}`);
				debugTargets.clearDebugTargets();
			}
		}),
		vscode.debug.onDidReceiveDebugSessionCustomEvent((event) => {
			if (event.event === 'DebugTargetsUpdated') {
				debugTargets.updateDebugTargets(event.session);
			} else if (event.event === 'AdapterLog') {
				dapLog.debug((event.body as { message?: string })?.message ?? '');
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.debug.showVariableInWindow', (arg?: unknown) =>
			openDebugVariableInspector(context, arg)
		),
		vscode.commands.registerCommand('1c-agy-tools.debug.evaluateExpression', () => {
			const editor = vscode.window.activeTextEditor;
			const selection =
				editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection).trim() : undefined;
			return openDebugEvaluatePanel(context, selection || undefined);
		}),
		vscode.commands.registerCommand('1c-agy-tools.debug.copyAgentSnapshot', () =>
			snapshotManager.copyLatestSnapshot()
		)
	);

	watchTargetTypesChanged(context);
	attachBslBreakpointNormalizer(context);
	registerMeasureFeature(context);
	debugTargets.init(context);
}
