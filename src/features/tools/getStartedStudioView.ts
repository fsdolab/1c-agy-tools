/**
 * Studio UI руководство «Начало работы»: встроенный walkthrough VS Code
 * с fallback во внешний CSP-безопасный Webview (`get-started.{html,css,js}`).
 *
 * @module tools/getStartedStudioView
 */

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	agyUiThemeHtmlAttrs,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import { logger } from '../../shared/runtime/structuredLogger';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/studio/webviewTemplate';

const log = logger.scope('walkthrough');

const WELCOMED_KEY = '1c-agy-tools.getStarted.welcomed';
const GET_STARTED_WALKTHROUGH_LOCAL_ID = '1c-agy-tools.getStarted';
const CMD_LINK_PREFIX = '](command:';

/** Параметры открытия руководства во вкладке Welcome. */
export interface OpenGetStartedOptions {
	scheduleDelayMs?: number;
}

interface WalkthroughStep {
	readonly title: string;
	readonly shortDescription: string;
	readonly extendedContent: string;
	readonly image: string;
	readonly commands: ReadonlyArray<readonly [label: string, command: string, keys?: string]>;
}

interface WalkthroughData {
	readonly title: string;
	readonly description: string;
	readonly steps: WalkthroughStep[];
}

interface PackageWalkthrough {
	title?: string;
	description?: string;
	steps?: Array<{ title: string; description: string; media?: { markdown?: string } }>;
}

interface PackageKeybinding {
	command: string;
	key: string;
	mac?: string;
}

type PackageWithContributes = {
	contributes?: { walkthroughs?: PackageWalkthrough[]; keybindings?: PackageKeybinding[] };
};

type GetStartedMessage =
	| { type: 'ready' }
	| { type: 'runCommand'; command?: string };

function delayMs(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function getWalkthroughCategoryId(context: vscode.ExtensionContext): string {
	return `${context.extension.id}#${GET_STARTED_WALKTHROUGH_LOCAL_ID}`;
}

function parseCommandsFromDescription(description: string): Array<[string, string]> {
	const commands: Array<[string, string]> = [];
	let cursor = 0;
	while (cursor < description.length) {
		const openBracket = description.indexOf('[', cursor);
		if (openBracket === -1) {
			break;
		}
		const closeBracket = description.indexOf(']', openBracket + 1);
		if (closeBracket === -1) {
			break;
		}
		if (description.indexOf(CMD_LINK_PREFIX, closeBracket) !== closeBracket) {
			cursor = closeBracket + 1;
			continue;
		}
		const valueStart = closeBracket + CMD_LINK_PREFIX.length;
		const closeParen = description.indexOf(')', valueStart);
		if (closeParen === -1) {
			break;
		}
		commands.push([
			description.slice(openBracket + 1, closeBracket).trim(),
			description.slice(valueStart, closeParen).trim(),
		]);
		cursor = closeParen + 1;
	}
	return commands;
}

function extractShortDescription(description: string): string {
	const splitIdx = description.indexOf('\n\n[');
	return splitIdx >= 0 ? description.slice(0, splitIdx).trim() : description.trim();
}

function extractImageFromMarkdown(md: string): string {
	const match = /!\[.*?\]\((?:images\/)?([^)]+)\)/.exec(md);
	return match ? match[1] : '';
}

/**
 * Извлекает текст шага без H1-заголовка и markdown-разметки изображений.
 */
export function extractExtendedContentFromMarkdown(md: string): string {
	return md
		.split('\n')
		.filter((line, index) => !(index === 0 && line.startsWith('# ')) && !line.trim().startsWith('!['))
		.join('\n')
		.trim();
}

function keybindingLabel(command: string, bindings: readonly PackageKeybinding[]): string | undefined {
	const matched = bindings.find((binding) => binding.command === command);
	const raw = matched
		? process.platform === 'darwin' && matched.mac
			? matched.mac
			: matched.key
		: command === 'workbench.view.debug'
			? process.platform === 'darwin'
				? 'shift+cmd+d'
				: 'ctrl+shift+d'
			: undefined;
	if (!raw) {
		return undefined;
	}
	const keyAliases: Readonly<Record<string, string>> = {
		ctrl: 'Ctrl',
		alt: 'Alt',
		shift: 'Shift',
		cmd: 'Cmd',
		meta: 'Cmd',
	};
	return raw
		.split('+')
		.map((part) => keyAliases[part.toLowerCase()] ?? (part.length === 1 ? part.toUpperCase() : part))
		.join('+');
}

async function loadWalkthroughData(context: vscode.ExtensionContext): Promise<WalkthroughData> {
	let pkg = context.extension?.packageJSON as PackageWithContributes | undefined;

	if (!pkg?.contributes?.walkthroughs?.length) {
		const pkgPath = path.join(context.extensionUri.fsPath, 'package.json');
		try {
			pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8')) as PackageWithContributes;
			log.debug('манифест walkthrough загружен с диска');
		} catch (error) {
			log.warn(`ошибка чтения ${pkgPath}: ${String(error)}`);
			pkg = {};
		}
	}

	const walkthrough = pkg?.contributes?.walkthroughs?.[0];
	const bindings = pkg?.contributes?.keybindings ?? [];
	const steps: WalkthroughStep[] = [];

	if (walkthrough?.steps?.length) {
		for (const step of walkthrough.steps) {
			const commands = parseCommandsFromDescription(step.description).map(
				([label, command]): [string, string, string?] => [label, command, keybindingLabel(command, bindings)]
			);
			let extendedContent = '';
			let image = '';
			const mdRel = step.media?.markdown;
			if (mdRel) {
				try {
					const mdRaw = await fs.readFile(path.join(context.extensionUri.fsPath, mdRel), 'utf8');
					image = extractImageFromMarkdown(mdRaw);
					extendedContent = extractExtendedContentFromMarkdown(mdRaw);
				} catch {
					/* шаг без markdown-файла */
				}
			}
			steps.push({
				title: step.title,
				shortDescription: extractShortDescription(step.description),
				extendedContent,
				image,
				commands,
			});
		}
	}

	return {
		title: walkthrough?.title ?? 'Начало работы с 1C-AGY Tools',
		description:
			walkthrough?.description ??
			'Нативные проекты 1C:EDT, 1cv8/ibcmd, сравнение и объединение, Studio-редакторы, отладка RDBG и OData Studio Console.',
		steps,
	};
}

function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

/**
 * Преобразует упрощённый Markdown шага walkthrough в безопасный HTML.
 */
export function simpleMarkdownToHtml(source: string): string {
	const formatInline = (line: string): string =>
		escapeHtml(line)
			.replaceAll(/\[([^\]]+)\]\([^)]+\)/g, '$1')
			.replaceAll(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
			.replaceAll(/`(.+?)`/g, '<code>$1</code>');

	let html = '';
	let inList = false;
	const lines = source.split('\n');
	for (let idx = 0; idx < lines.length; idx++) {
		const line = lines[idx];
		const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
		if (bullet) {
			html += (inList ? '' : '<ul>') + `<li>${formatInline(bullet[1])}</li>`;
			inList = true;
			continue;
		}
		if (inList) {
			html += '</ul>';
			inList = false;
		} else if (idx > 0) {
			html += '<br>';
		}
		html += formatInline(line);
	}
	return inList ? `${html}</ul>` : html;
}

async function renderStudioWalkthroughHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	data: WalkthroughData
): Promise<string> {
	const stepsNav = data.steps
		.map(
			(step, idx) =>
				`<button type="button" class="nav-step" data-step="${idx}" title="${escapeHtml(step.title)}">` +
				`<span class="nav-num">${idx + 1}</span>` +
				`<span class="nav-title">${escapeHtml(step.title)}</span>` +
				`</button>`
		)
		.join('');

	const stepsContent = data.steps
		.map((step, idx) => {
			const commandsHtml = step.commands
				.map(([label, cmd, keys]) => {
					const tip = keys
						? `<div class="cmd-tip">Совет: используйте сочетание клавиш <span class="cmd-keys">${escapeHtml(keys)}</span></div>`
						: '';
					return `<div class="cmd"><button type="button" class="cmd-btn" data-command="${escapeHtml(cmd)}">${escapeHtml(label)}</button>${tip}</div>`;
				})
				.join('');
			return (
				`<div class="step-content" data-step="${idx}" ${idx > 0 ? 'hidden' : ''}>` +
				`<h2>${escapeHtml(step.title)}</h2>` +
				`<p class="lead">${escapeHtml(step.shortDescription)}</p>` +
				`<div class="extended">${simpleMarkdownToHtml(step.extendedContent)}</div>` +
				`<div class="commands">${commandsHtml}</div>` +
				`</div>`
			);
		})
		.join('');

	const nonce = randomBytes(16).toString('base64');
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'get-started.css')).toString();
	const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'get-started.js')).toString();
	const template = await loadWebviewTemplate(extensionUri, 'get-started.html');

	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyUiCssUri(webview, extensionUri),
		AGY_UI_ATTRS: agyUiThemeHtmlAttrs(readAgyUiThemeConfig()),
		CSS_URI: cssUri,
		JS_URI: jsUri,
		WALKTHROUGH_TITLE: escapeHtml(data.title),
		WALKTHROUGH_DESCRIPTION: escapeHtml(data.description),
		STEPS_NAV: stepsNav,
		STEPS_CONTENT: stepsContent,
	});
}

async function openWalkthroughWebview(context: vscode.ExtensionContext): Promise<void> {
	const data = await loadWalkthroughData(context);
	if (data.steps.length === 0) {
		void vscode.window.showWarningMessage('Walkthrough: шаги не найдены в package.json');
		return;
	}

	const panel = vscode.window.createWebviewPanel(
		'1cAgyToolsGetStarted',
		data.title,
		vscode.ViewColumn.One,
		{
			enableScripts: true,
			localResourceRoots: [
				vscode.Uri.joinPath(context.extensionUri, 'walkthrough', 'images'),
				vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview'),
			],
		}
	);

	const imagesBase = panel.webview
		.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'walkthrough', 'images'))
		.toString();
	const imageNames = data.steps.map((step) => step.image);

	const themeSub = onDidChangeAnyTheme((uiTheme) => {
		void panel.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
	});
	const messageSub = panel.webview.onDidReceiveMessage((msg: GetStartedMessage) => {
		if (!msg || typeof msg.type !== 'string') {
			return;
		}
		if (msg.type === 'ready') {
			void panel.webview.postMessage({
				type: 'init',
				imagesBase,
				imageNames,
				uiTheme: readAgyUiThemeConfig(),
			});
			return;
		}
		if (msg.type === 'runCommand' && msg.command) {
			void vscode.commands.executeCommand(msg.command);
		}
	});
	panel.onDidDispose(() => {
		themeSub.dispose();
		messageSub.dispose();
	});

	panel.webview.html = await renderStudioWalkthroughHtml(panel.webview, context.extensionUri, data);
}

async function openBuiltinWalkthroughWithFallback(
	context: vscode.ExtensionContext,
	scheduleDelayMs: number
): Promise<void> {
	if (scheduleDelayMs > 0) {
		await delayMs(scheduleDelayMs);
	}
	const categoryId = getWalkthroughCategoryId(context);
	const tryOpen = (): Thenable<unknown> =>
		vscode.commands.executeCommand('workbench.action.openWalkthrough', categoryId, false);
	try {
		await tryOpen();
	} catch (error) {
		log.warn(`открытие walkthrough: ${String(error)}, повтор через 400 мс`);
		await delayMs(400);
		try {
			await tryOpen();
		} catch (retryError) {
			log.warn(`повторное открытие не удалось: ${String(retryError)}, открываем Studio Webview`);
			await openWalkthroughWebview(context);
		}
	}
}

/**
 * Открывает руководство «Начало работы» (встроенный walkthrough VS Code или Studio Webview).
 */
export function openGetStartedWalkthrough(
	context: vscode.ExtensionContext,
	options?: OpenGetStartedOptions
): void {
	if (vscode.env.appName.toLowerCase().includes('cursor')) {
		void openWalkthroughWebview(context);
		return;
	}
	void openBuiltinWalkthroughWithFallback(context, options?.scheduleDelayMs ?? 0);
}

/** Регистрирует команду `1c-agy-tools.help.openGetStarted`. */
export function registerGetStarted(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.commands.registerCommand('1c-agy-tools.help.openGetStarted', () => {
			openGetStartedWalkthrough(context);
		})
	);
}

/** Однократный автопоказ руководства при первом запуске расширения. */
export function showGetStartedOnFirstRun(context: vscode.ExtensionContext): void {
	if (context.globalState.get(WELCOMED_KEY)) {
		return;
	}
	void context.globalState.update(WELCOMED_KEY, true);
	openGetStartedWalkthrough(context, { scheduleDelayMs: 750 });
}
