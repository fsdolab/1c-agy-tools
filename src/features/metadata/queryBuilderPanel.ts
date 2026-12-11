/**
 * Standalone Webview-панель Конструктора запросов для BSL-модулей (включая модули форм).
 * Делегирует управление сессией в `queryBuilderHost.ts` с учётом настройки `queryBuilder.openMode`.
 * @module queryBuilderPanel
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	extractBslStringLiteralAt,
	extractQueryWithResultBlockAt,
	formatQueryForBslLiteral,
	generateQueryWithResultCode,
	resolveEdtSrcRootForBslFile,
	type BslQueryTarget,
	type BslQueryWizardMode,
} from './bslQueryWizard';
import { openQueryBuilderSession } from './queryBuilderHost';

async function resolveFallbackWorkspaceEdtSrcRoot(): Promise<string | undefined> {
	for (const folder of vscode.workspace.workspaceFolders ?? []) {
		const root = folder.uri.fsPath;
		for (const candidate of [root, path.join(root, 'src'), path.join(root, 'cfg', 'src')]) {
			try {
				await fs.access(path.join(candidate, 'Configuration', 'Configuration.mdo'));
				return candidate;
			} catch {
				/* не найдено */
			}
		}
	}
	return undefined;
}

/**
 * Открывает Конструктор запросов для активного `.bsl`-редактора (модуля формы, модуля объекта и т.д.).
 */
export async function openBslQueryBuilderPanel(
	context: vscode.ExtensionContext,
	editor: vscode.TextEditor,
	requestedMode: BslQueryWizardMode,
	overrideOffset?: number
): Promise<void> {
	const document = editor.document;
	const text = document.getText();
	const offset = overrideOffset ?? document.offsetAt(editor.selection.active);

	let target: BslQueryTarget;
	if (requestedMode === 'withResult') {
		const blockTarget = extractQueryWithResultBlockAt(text, offset);
		if (blockTarget) {
			target = blockTarget;
		} else {
			const lit = extractBslStringLiteralAt(text, offset);
			target = {
				mode: 'withResult',
				queryText: lit.queryText,
				rangeStart: lit.rangeStart,
				rangeEnd: lit.rangeEnd,
				lineIndent: lit.lineIndent,
				resultKind: 'iteration',
				queryVarName: 'Запрос',
			};
		}
	} else {
		target = extractBslStringLiteralAt(text, offset);
	}

	const edtSrcRoot =
		(await resolveEdtSrcRootForBslFile(document.uri.fsPath)) ??
		(await resolveFallbackWorkspaceEdtSrcRoot());

	if (!edtSrcRoot) {
		void vscode.window.showWarningMessage(
			'Корень EDT-проекта (Configuration.mdo) не найден: дерево базы данных в конструкторе будет пустым.'
		);
	}

	const fileLabel = path.basename(document.uri.fsPath);
	const parentLabel = path.basename(path.dirname(document.uri.fsPath));
	const title =
		target.mode === 'withResult'
			? 'Конструктор запроса с обработкой результата'
			: 'Конструктор запроса';
	const subtitle = `${parentLabel}/${fileLabel}`;
	const sourceSelection = editor.selection;
	const sourceColumn = editor.viewColumn;

	await openQueryBuilderSession(context, {
		sourceKind: 'bsl',
		title,
		subtitle,
		queryText: target.queryText,
		edtSrcRoot,
		supportsBatches: true,
		mode: target.mode,
		resultKind: target.resultKind ?? 'iteration',
		queryVarName: target.queryVarName ?? 'Запрос',
		ownerKey: document.uri.toString(),
		sourceEditor: editor,
		sourceSelection,
		sourceColumn,
		onApply: async (result) => {
			const qText = result.queryText ?? '';
			const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
			const replacement =
				target.mode === 'withResult'
					? generateQueryWithResultCode({
							queryText: qText,
							lineIndent: target.lineIndent,
							eol,
							resultKind: result.resultKind ?? target.resultKind ?? 'iteration',
							queryVarName: result.queryVarName ?? target.queryVarName ?? 'Запрос',
						})
					: formatQueryForBslLiteral(qText, target.lineIndent, eol);

			const startPos = document.positionAt(target.rangeStart);
			const endPos = document.positionAt(target.rangeEnd);
			const edit = new vscode.WorkspaceEdit();
			edit.replace(document.uri, new vscode.Range(startPos, endPos), replacement);
			const applied = await vscode.workspace.applyEdit(edit);
			if (applied) {
				const targetEditor = await vscode.window.showTextDocument(document, {
					viewColumn: sourceColumn,
					preserveFocus: false,
				});
				const insertedEndPos = document.positionAt(target.rangeStart + replacement.length);
				targetEditor.selection = new vscode.Selection(startPos, insertedEndPos);
				targetEditor.revealRange(
					new vscode.Range(startPos, insertedEndPos),
					vscode.TextEditorRevealType.InCenterIfOutsideViewport
				);
			}
		},
	});
}
