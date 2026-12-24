/**
 * Дерево и команды подключения к предметам (целям) отладки 1С.
 *
 * @module debug/native/core/debugTargetResolver
 */

import * as vscode from 'vscode';

interface DebugTargetNode {
	readonly Id: string;
	readonly User: string;
	readonly Seance: string;
	readonly Type: string;
}

interface DebugTargetsPayload {
	readonly Items?: DebugTargetNode[];
}

class DebugTargetsProvider implements vscode.TreeDataProvider<DebugTargetNode> {
	private targets: DebugTargetNode[] = [];
	private readonly emitter = new vscode.EventEmitter<void>();

	readonly onDidChangeTreeData: vscode.Event<void | DebugTargetNode | DebugTargetNode[] | null | undefined> =
		this.emitter.event;

	replaceTargets(items: readonly DebugTargetNode[]): void {
		this.targets = [...items];
		this.emitter.fire();
	}

	getTreeItem(node: DebugTargetNode): vscode.TreeItem {
		const treeItem = new vscode.TreeItem(`${node.Type} (${node.User}, ${node.Seance})`);
		treeItem.id = node.Id;
		treeItem.contextValue = node.Id;
		return treeItem;
	}

	getChildren(node?: DebugTargetNode): DebugTargetNode[] {
		return node ? [] : this.targets;
	}
}

const targetsProvider = new DebugTargetsProvider();

function attachToTarget(targetId: string): void {
	const active = vscode.debug.activeDebugSession;
	if (!active) {
		return;
	}
	void active.customRequest('AttachDebugTargetRequest', { Id: targetId });
}

async function connectTargetCommand(node?: DebugTargetNode): Promise<void> {
	if (node?.Id) {
		attachToTarget(node.Id);
		return;
	}

	const active = vscode.debug.activeDebugSession;
	if (!active) {
		void vscode.window.showInformationMessage('Нет активной сессии отладки 1С.');
		return;
	}

	let targets: DebugTargetNode[] = [];
	try {
		const resp = (await active.customRequest('DebugTargetsRequest')) as DebugTargetsPayload | undefined;
		targets = Array.isArray(resp?.Items) ? resp.Items : [];
		targetsProvider.replaceTargets(targets);
	} catch {
		// Игнорируем ошибку, если DAP-сессия уже завершилась
	}

	if (targets.length === 0) {
		void vscode.window.showInformationMessage('Нет доступных целей отладки для подключения.');
		return;
	}

	const chosen = await vscode.window.showQuickPick(
		targets.map((item) => ({
			label: `${item.Type} (${item.User}, ${item.Seance})`,
			id: item.Id,
		})),
		{ title: 'Подключиться к цели отладки' }
	);
	if (chosen) {
		attachToTarget(chosen.id);
	}
}

/** Регистрирует дерево «Цели отладки» и команду подключения к предмету отладки. */
export function init(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.window.registerTreeDataProvider('1c-agy-tools-debug-targets', targetsProvider),
		vscode.commands.registerCommand(
			'1c-agy-tools.debug.connectTarget',
			(item?: DebugTargetNode) => connectTargetCommand(item)
		)
	);
}

/** Очищает дерево целей отладки при завершении сессии. */
export function clearDebugTargets(): void {
	targetsProvider.replaceTargets([]);
}

/** Обновляет список целей отладки из активной DAP-сессии. */
export function updateDebugTargets(session: vscode.DebugSession): void {
	void session.customRequest('DebugTargetsRequest').then(
		(resp: DebugTargetsPayload | undefined) => {
			targetsProvider.replaceTargets(Array.isArray(resp?.Items) ? resp.Items : []);
		},
		() => undefined
	);
}
