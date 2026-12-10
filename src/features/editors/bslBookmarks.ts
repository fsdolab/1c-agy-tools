/**
 * Закладки в BSL-редакторе: хранение в `workspaceState`, отрисовка иконок в gutter
 * и команды переключения/навигации/очистки.
 * @module bslBookmarks
 */

import * as vscode from 'vscode';
import {
	adjustBookmarksForTextChange,
	findNextBookmarkLine,
	findPrevBookmarkLine,
	normalizeBookmarkFilePath,
	normalizeBookmarkLines,
	toggleBookmarkLine,
	type BslBookmarkStoreState,
} from './bslBookmarksCore';

const BOOKMARKS_STATE_KEY = '1c-agy-tools.bsl.bookmarks';

const BOOKMARK_SVG_DATA_URI = vscode.Uri.parse(
	'data:image/svg+xml;utf8,' +
		encodeURIComponent(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">' +
				'<path fill="#3794ff" d="M4 2.5A1.5 1.5 0 0 1 5.5 1h5A1.5 1.5 0 0 1 12 2.5V14l-4-2.5L4 14V2.5z"/>' +
				'</svg>'
		)
);

function isBslDocument(document: vscode.TextDocument): boolean {
	if (document.languageId.toLowerCase() === 'bsl') {
		return true;
	}
	const fsPath = document.uri.fsPath.toLowerCase();
	return fsPath.endsWith('.bsl') || fsPath.endsWith('.os');
}

function getActiveBslEditor(): vscode.TextEditor | undefined {
	const editor = vscode.window.activeTextEditor;
	if (!editor || !isBslDocument(editor.document)) {
		return undefined;
	}
	return editor;
}

function moveCursorToLine(editor: vscode.TextEditor, line: number): void {
	const safeLine = Math.max(0, Math.min(line, Math.max(0, editor.document.lineCount - 1)));
	const pos = new vscode.Position(safeLine, 0);
	editor.selection = new vscode.Selection(pos, pos);
	editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

/**
 * Регистрирует подсистему закладок BSL-редактора и все связанные команды.
 */
export function registerBslBookmarks(context: vscode.ExtensionContext): vscode.Disposable[] {
	const decorationType = vscode.window.createTextEditorDecorationType({
		gutterIconPath: BOOKMARK_SVG_DATA_URI,
		gutterIconSize: 'contain',
		overviewRulerColor: 'rgba(55, 148, 255, 0.75)',
		overviewRulerLane: vscode.OverviewRulerLane.Left,
		isWholeLine: true,
		backgroundColor: 'rgba(55, 148, 255, 0.08)',
	});

	let state: BslBookmarkStoreState = sanitizeStoreState(
		context.workspaceState.get<BslBookmarkStoreState>(BOOKMARKS_STATE_KEY)
	);

	const saveState = async (): Promise<void> => {
		await context.workspaceState.update(BOOKMARKS_STATE_KEY, state);
	};

	const getLinesForDocument = (document: vscode.TextDocument): number[] => {
		const key = normalizeBookmarkFilePath(document.uri.fsPath);
		return state[key] ?? [];
	};

	const setLinesForDocument = async (document: vscode.TextDocument, lines: number[]): Promise<void> => {
		const key = normalizeBookmarkFilePath(document.uri.fsPath);
		const normalized = normalizeBookmarkLines(lines);
		if (normalized.length === 0) {
			delete state[key];
		} else {
			state[key] = normalized;
		}
		await saveState();
	};

	const applyDecorationsToEditor = (editor: vscode.TextEditor | undefined): void => {
		if (!editor) {
			return;
		}
		if (!isBslDocument(editor.document)) {
			editor.setDecorations(decorationType, []);
			return;
		}
		const maxLine = Math.max(0, editor.document.lineCount - 1);
		const ranges = getLinesForDocument(editor.document)
			.filter((line) => line >= 0 && line <= maxLine)
			.map((line) => new vscode.Range(line, 0, line, 0));
		editor.setDecorations(decorationType, ranges);
	};

	const refreshAllVisibleEditors = (): void => {
		for (const editor of vscode.window.visibleTextEditors) {
			applyDecorationsToEditor(editor);
		}
	};

	refreshAllVisibleEditors();

	const disposables: vscode.Disposable[] = [
		decorationType,

		vscode.window.onDidChangeActiveTextEditor((editor) => {
			applyDecorationsToEditor(editor);
		}),

		vscode.window.onDidChangeVisibleTextEditors(() => {
			refreshAllVisibleEditors();
		}),

		vscode.workspace.onDidChangeTextDocument((event) => {
			if (!isBslDocument(event.document) || event.contentChanges.length === 0) {
				return;
			}
			const existing = getLinesForDocument(event.document);
			if (existing.length === 0) {
				return;
			}
			let updated = existing;
			for (const change of event.contentChanges) {
				const insertedLineCount = change.text.split('\n').length - 1;
				updated = adjustBookmarksForTextChange(updated, {
					startLine: change.range.start.line,
					endLine: change.range.end.line,
					insertedLineCount,
				});
			}
			const maxLine = Math.max(0, event.document.lineCount - 1);
			updated = updated.filter((line) => line >= 0 && line <= maxLine);
			void setLinesForDocument(event.document, updated).then(() => {
				for (const editor of vscode.window.visibleTextEditors) {
					if (editor.document.uri.toString() === event.document.uri.toString()) {
						applyDecorationsToEditor(editor);
					}
				}
			});
		}),

		vscode.commands.registerCommand('1c-agy-tools.bsl.toggleBookmark', async () => {
			const editor = getActiveBslEditor();
			if (!editor) {
				return;
			}
			const line = editor.selection.active.line;
			const nextLines = toggleBookmarkLine(getLinesForDocument(editor.document), line);
			await setLinesForDocument(editor.document, nextLines);
			refreshAllVisibleEditors();
		}),

		vscode.commands.registerCommand('1c-agy-tools.bsl.nextBookmark', () => {
			const editor = getActiveBslEditor();
			if (!editor) {
				return;
			}
			const nextLine = findNextBookmarkLine(getLinesForDocument(editor.document), editor.selection.active.line);
			if (nextLine === undefined) {
				void vscode.window.setStatusBarMessage('В текущем BSL-файле нет закладок', 2500);
				return;
			}
			moveCursorToLine(editor, nextLine);
		}),

		vscode.commands.registerCommand('1c-agy-tools.bsl.prevBookmark', () => {
			const editor = getActiveBslEditor();
			if (!editor) {
				return;
			}
			const prevLine = findPrevBookmarkLine(getLinesForDocument(editor.document), editor.selection.active.line);
			if (prevLine === undefined) {
				void vscode.window.setStatusBarMessage('В текущем BSL-файле нет закладок', 2500);
				return;
			}
			moveCursorToLine(editor, prevLine);
		}),

		vscode.commands.registerCommand('1c-agy-tools.bsl.clearBookmarks', async () => {
			const editor = getActiveBslEditor();
			if (!editor) {
				return;
			}
			await setLinesForDocument(editor.document, []);
			refreshAllVisibleEditors();
		}),

		vscode.commands.registerCommand('1c-agy-tools.bsl.clearAllBookmarks', async () => {
			state = {};
			await saveState();
			refreshAllVisibleEditors();
		}),
	];

	return disposables;
}

function sanitizeStoreState(raw: unknown): BslBookmarkStoreState {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return {};
	}
	const out: BslBookmarkStoreState = {};
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		if (!Array.isArray(v)) {
			continue;
		}
		const normalized = normalizeBookmarkLines(v.filter((item): item is number => typeof item === 'number'));
		if (normalized.length > 0) {
			out[normalizeBookmarkFilePath(k)] = normalized;
		}
	}
	return out;
}
