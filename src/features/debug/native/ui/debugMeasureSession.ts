/**
 * Сессия замера производительности 1С в отладчике: команды, индикатор в статус-баре,
 * построчные декорации в `.bsl`-файлах и открытие Studio-панели результатов.
 *
 * @module debug/native/ui/debugMeasureSession
 */

import * as vscode from 'vscode';
import { logger } from '../../../../shared/runtime/structuredLogger';
import { DEBUG_TYPE } from '../../debugConstants';
import { disposeMeasureResultsPanel, showMeasureResultsPanel } from './measureStudioPanel';

const dapLog = logger.scope('dap');

const CONTEXT_MEASURE_ACTIVE = 'agyTools.debug.measureActive';
const PANEL_OPEN_DEBOUNCE_MS = 500;

export interface MeasureLine {
	line: number;
	count: number;
	seconds: number;
	ownSeconds: number;
	serverCall: boolean;
}

export interface MeasureModule {
	path: string;
	lines: MeasureLine[];
}

export interface MeasureResults {
	totalSeconds: number;
	modules: MeasureModule[];
}

interface MeasureSessionState {
	active: boolean;
	switching: boolean;
	results?: MeasureResults;
	statusItem?: vscode.StatusBarItem;
	lineDecoration?: vscode.TextEditorDecorationType;
	revealTimer?: ReturnType<typeof setTimeout>;
}

const sessionState: MeasureSessionState = {
	active: false,
	switching: false,
};

function formatElapsed(seconds: number): string {
	return seconds >= 1 ? `${seconds.toFixed(2)} с` : `${(seconds * 1000).toFixed(1)} мс`;
}

function normPath(filePath: string): string {
	return filePath.replace(/\\/g, '/').toLowerCase();
}

function updateActiveContext(active: boolean): void {
	sessionState.active = active;
	void vscode.commands.executeCommand('setContext', CONTEXT_MEASURE_ACTIVE, active);
}

function clearRevealTimer(): void {
	if (sessionState.revealTimer !== undefined) {
		clearTimeout(sessionState.revealTimer);
		sessionState.revealTimer = undefined;
	}
}

function syncStatusBar(): void {
	if (!sessionState.active && !sessionState.results) {
		sessionState.statusItem?.hide();
		return;
	}
	if (!sessionState.statusItem) {
		sessionState.statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);
	}
	if (sessionState.active) {
		sessionState.statusItem.text = '$(dashboard) Замер производительности…';
		sessionState.statusItem.tooltip = 'Идёт замер производительности 1С. Нажмите, чтобы остановить.';
		sessionState.statusItem.command = '1c-agy-tools.debug.measure.stop';
	} else if (sessionState.results) {
		sessionState.statusItem.text = `$(dashboard) Замер: ${formatElapsed(sessionState.results.totalSeconds)}`;
		sessionState.statusItem.tooltip = 'Результаты замера производительности 1С. Нажмите, чтобы открыть таблицу.';
		sessionState.statusItem.command = '1c-agy-tools.debug.measure.showResults';
	}
	sessionState.statusItem.show();
}

function buildFileDecorations(
	document: vscode.TextDocument,
	snapshot: MeasureResults
): vscode.DecorationOptions[] {
	const currentPath = normPath(document.uri.fsPath);
	const mod = snapshot.modules.find((entry) => normPath(entry.path) === currentPath);
	if (!mod) {
		return [];
	}

	const entriesByLine0 = new Map<number, MeasureLine>();
	const textByLine0 = new Map<number, string>();
	let maxTextLen = 0;

	for (const item of mod.lines) {
		const line0 = item.line - 1;
		const text = measureLabel(item, snapshot.totalSeconds);
		entriesByLine0.set(line0, item);
		textByLine0.set(line0, text);
		if (text.length > maxTextLen) {
			maxTextLen = text.length;
		}
	}

	const width = `${maxTextLen + 1}ch`;
	const options: vscode.DecorationOptions[] = [];

	for (let line0 = 0; line0 < document.lineCount; line0 += 1) {
		const entry = entriesByLine0.get(line0);
		const range = new vscode.Range(line0, 0, line0, 0);
		if (!entry) {
			options.push({ range, renderOptions: { before: { contentText: '', width } } });
			continue;
		}
		options.push({
			range,
			renderOptions: {
				before: {
					contentText: textByLine0.get(line0),
					width,
				},
			},
			hoverMessage: new vscode.MarkdownString(
				`Замер производительности: выполнений — ${entry.count}, ` +
					`время — ${formatElapsed(entry.seconds)}, ` +
					`без вложенных вызовов — ${formatElapsed(entry.ownSeconds)}` +
					(entry.serverCall ? ', есть серверный вызов' : '')
			),
		});
	}

	return options;
}

function redrawEditorDecorations(): void {
	if (!sessionState.lineDecoration) {
		sessionState.lineDecoration = vscode.window.createTextEditorDecorationType({
			before: {
				color: new vscode.ThemeColor('editorCodeLens.foreground'),
				margin: '0 1.5em 0 0',
			},
		});
	}

	for (const editor of vscode.window.visibleTextEditors) {
		if (!editor.document.uri.fsPath.toLowerCase().endsWith('.bsl')) {
			continue;
		}
		const items = sessionState.results ? buildFileDecorations(editor.document, sessionState.results) : [];
		editor.setDecorations(sessionState.lineDecoration, items);
	}
}

async function setMeasureMode(enabled: boolean): Promise<void> {
	const activeSession = vscode.debug.activeDebugSession;
	if (!activeSession || activeSession.type !== DEBUG_TYPE) {
		void vscode.window.showWarningMessage('Замер производительности доступен только в сессии отладки 1С.');
		return;
	}
	if (sessionState.switching) {
		return;
	}

	sessionState.switching = true;
	try {
		await activeSession.customRequest('SetMeasureModeRequest', { enabled });
	} catch (error) {
		dapLog.error(`Ошибка переключения замера производительности: ${String(error)}`);
		void vscode.window.showErrorMessage('Не удалось переключить режим замера производительности.');
		return;
	} finally {
		sessionState.switching = false;
	}

	updateActiveContext(enabled);
	dapLog.info(`замер производительности ${enabled ? 'запущен' : 'остановлен'}`);
	if (enabled) {
		clearRevealTimer();
		sessionState.results = undefined;
		redrawEditorDecorations();
	}
	syncStatusBar();
}

function resetMeasureResults(): void {
	clearRevealTimer();
	sessionState.results = undefined;
	syncStatusBar();
	redrawEditorDecorations();
	disposeMeasureResultsPanel();
}

function scheduleResultsPanelOpen(extensionUri: vscode.Uri): void {
	clearRevealTimer();
	sessionState.revealTimer = setTimeout(() => {
		sessionState.revealTimer = undefined;
		if (sessionState.results) {
			void showMeasureResultsPanel(sessionState.results, extensionUri);
		}
	}, PANEL_OPEN_DEBOUNCE_MS);
}

/**
 * Регистрирует команды замера производительности, обработку событий DAP-сессии
 * и декорации в `.bsl`-редакторах.
 */
export function registerMeasureFeature(context: vscode.ExtensionContext): void {
	updateActiveContext(false);

	context.subscriptions.push(
		vscode.commands.registerCommand('1c-agy-tools.debug.measure.start', () => setMeasureMode(true)),
		vscode.commands.registerCommand('1c-agy-tools.debug.measure.stop', () => setMeasureMode(false)),
		vscode.commands.registerCommand('1c-agy-tools.debug.measure.clear', () => resetMeasureResults()),
		vscode.commands.registerCommand('1c-agy-tools.debug.measure.showResults', () => {
			if (sessionState.results) {
				void showMeasureResultsPanel(sessionState.results, context.extensionUri);
			} else {
				void vscode.window.showInformationMessage('Нет результатов замера производительности.');
			}
		}),
		vscode.debug.onDidReceiveDebugSessionCustomEvent((event) => {
			if (event.event !== 'MeasureResults' || event.session.type !== DEBUG_TYPE) {
				return;
			}
			sessionState.results = event.body as MeasureResults;
			dapLog.debug(
				`результаты замера: модулей ${sessionState.results.modules.length}, всего ${formatElapsed(sessionState.results.totalSeconds)}`
			);
			syncStatusBar();
			redrawEditorDecorations();
			if (!sessionState.active) {
				scheduleResultsPanelOpen(context.extensionUri);
			}
		}),
		vscode.window.onDidChangeVisibleTextEditors(() => redrawEditorDecorations()),
		vscode.debug.onDidTerminateDebugSession((session) => {
			if (session.type === DEBUG_TYPE && sessionState.active) {
				updateActiveContext(false);
				syncStatusBar();
			}
		}),
		{
			dispose: () => {
				clearRevealTimer();
				sessionState.statusItem?.dispose();
				sessionState.statusItem = undefined;
				sessionState.lineDecoration?.dispose();
				sessionState.lineDecoration = undefined;
			},
		}
	);
}

/**
 * Формирует строковую подпись замера перед строкой кода.
 * Использует текстовый селектор начертания (`\uFE0E`) у символа молнии.
 */
export function measureLabel(
	line: Pick<MeasureLine, 'count' | 'seconds' | 'serverCall'>,
	totalSeconds: number
): string {
	const pct = totalSeconds > 0 ? ((line.seconds / totalSeconds) * 100).toFixed(1) : '0.0';
	const mark = line.serverCall ? ' \u26A1\uFE0E' : '';
	return `${line.count} × ${formatElapsed(line.seconds)} · ${pct} %${mark}`;
}
