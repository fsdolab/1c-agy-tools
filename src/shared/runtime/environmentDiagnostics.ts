/**
 * Диагностика окружения, форматирование сводки для поддержки и помощники удалённых сред.
 * (`collectEnvironmentSummary` без `sync_fs`).
 *
 * @module runtime/environmentDiagnostics
 */

import * as fsp from 'node:fs/promises';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { resolveAntigravityPluginDir } from '../../features/agy/agyCore';
import { evaluateOptionalModules, formatModulesSummaryLines } from '../../features/agy/moduleAvailability';
import { cestartCandidates, cestartFileName } from '../../features/ibases/platformLauncher';
import { projectConfiguration } from '../workspace/projectContextAdapter';
import { currentRoot } from '../workspace/activeProjectState';
import { readComponentStates } from './componentDownloader';
import { findEdtInstallationsAsync, pickEdtInstallation } from './edtInstallLocator';
import { parseDotEnv } from './envConfigStore';
import {
	describePlatformInstallationsAsync,
	platformInstallRootsAsync,
	resolvePlatformBinaryInRootsAsync,
} from './platformLocator';

const HOST_EXTENSION_ID = 'fsdolab.1c-agy-tools';

// ---------------------------------------------------------------------------
// Environment summary types & formatters
// ---------------------------------------------------------------------------

export interface EnvironmentToolInfo {
	path?: string;
	version?: string;
}

export interface EnvironmentComponentInfo {
	title: string;
	version?: string;
	cachePath?: string;
	overridePath?: string;
	autoloadOff: boolean;
}

export interface EnvironmentPlatformInstallation {
	root: string;
	versions: string[];
}

export interface EnvironmentSummary {
	os: string;
	arch: string;
	editor: string;
	editorVersion: string;
	remoteName?: string;
	workspaceTrusted?: boolean;
	extensionVersion: string;
	mcpVersion?: string;
	optionalModules?: string[];
	nodeVersion: string;
	components: EnvironmentComponentInfo[];
	platformInstallations: EnvironmentPlatformInstallation[];
	cestartPath?: string;
	racPath?: string;
	edtVersions: string[];
	edtCliPath?: string;
}

export function formatEnvironmentSummary(summary: EnvironmentSummary): string {
	const lines = [
		'## Окружение',
		'',
		`- ОС: ${summary.os} (${summary.arch})`,
		`- Редактор: ${summary.editor} ${summary.editorVersion}`,
	];
	if (summary.remoteName) {
		lines.push(`- Удалённый режим: ${summary.remoteName}`);
	}
	if (summary.workspaceTrusted !== undefined) {
		lines.push(`- Рабочая область: ${summary.workspaceTrusted ? 'доверенная' : 'ограниченная'}`);
	}
	lines.push(`- Расширение: ${summary.extensionVersion}`);
	lines.push(`- MCP: ${summary.mcpVersion ?? 'не установлено'}`);
	lines.push(`- Node: ${summary.nodeVersion}`);
	lines.push('- Компоненты:');
	if (summary.components.length === 0) {
		lines.push('  - нет');
	} else {
		for (const component of summary.components) {
			lines.push(`  - ${formatComponentLine(component)}`);
		}
	}
	lines.push(`- Платформа 1С: ${formatPlatformInstallations(summary.platformInstallations)}`);
	lines.push(`- 1cestart: ${summary.cestartPath ?? 'не найден'}`);
	lines.push(`- rac: ${summary.racPath ?? 'не найден'}`);
	lines.push(
		`- 1С:EDT: ${summary.edtVersions.length > 0 ? summary.edtVersions.join(', ') : 'не найдена'}`
	);
	if (summary.edtCliPath) {
		lines.push(`- 1cedtcli: ${summary.edtCliPath}`);
	}
	if (summary.optionalModules && summary.optionalModules.length > 0) {
		lines.push('- Опциональные модули:');
		for (const line of summary.optionalModules) {
			lines.push(`  ${line}`);
		}
	}
	return `${lines.join('\n')}\n`;
}

export function formatPlatformInstallations(installations: readonly EnvironmentPlatformInstallation[]): string {
	if (installations.length === 0) {
		return 'не найдена';
	}
	return installations
		.map((item) => (item.versions.length > 0 ? `${item.versions.join(', ')} в ${item.root}` : item.root))
		.join('; ');
}

export function formatToolLine(label: string, tool: EnvironmentToolInfo): string {
	const parts = [tool.version, tool.path].filter((part): part is string => part !== undefined && part !== '');
	if (parts.length === 0) {
		return `- ${label}: не найден`;
	}
	return `- ${label}: ${parts.join(', ')}`;
}

export function formatComponentLine(component: EnvironmentComponentInfo): string {
	const parts = [component.version ?? 'не загружен'];
	if (component.cachePath) {
		parts.push(component.cachePath);
	}
	if (component.overridePath) {
		parts.push(`свой путь: ${component.overridePath}`);
	}
	if (component.autoloadOff) {
		parts.push('автозагрузка выключена');
	}
	return `${component.title}: ${parts.join(', ')}`;
}

// ---------------------------------------------------------------------------
// Async summary collection (0 sync_fs)
// ---------------------------------------------------------------------------

async function readInstalledAgyPluginVersionAsync(): Promise<string | undefined> {
	const manifest = path.join(resolveAntigravityPluginDir(), 'plugin.json');
	try {
		const raw = await fsp.readFile(manifest, 'utf8');
		const parsed = JSON.parse(raw) as { version?: string };
		return parsed.version?.trim() || 'установлен';
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return undefined;
		}
		return 'установлен';
	}
}

async function readSafeModulesSummaryAsync(config: vscode.WorkspaceConfiguration): Promise<string[]> {
	const root = currentRoot();
	let envRecord: Record<string, string | undefined> = {};
	if (root) {
		const envPath = path.join(root, '.env');
		try {
			const raw = await fsp.readFile(envPath, 'utf8');
			envRecord = Object.fromEntries(parseDotEnv(raw));
		} catch {
			envRecord = {};
		}
	}
	const states = evaluateOptionalModules(
		{
			rag: config.get<string>('modules.rag.enabled', 'auto'),
			techlogCh: config.get<string>('modules.techlogCh.enabled', 'auto'),
			dataConnector: config.get<string>('modules.dataConnector.enabled', 'auto'),
			repoSync: config.get<string>('modules.repoSync.enabled', 'auto'),
			runtime: config.get<string>('modules.runtime.enabled', 'auto'),
		},
		envRecord
	);
	return formatModulesSummaryLines(states);
}

function readExtensionVersion(extensionId: string): string | undefined {
	const extension = vscode.extensions.getExtension(extensionId);
	const version = (extension?.packageJSON as { version?: string } | undefined)?.version?.trim();
	return version === '' ? undefined : version;
}

function fallbackExtensionVersion(context: vscode.ExtensionContext): string {
	const version = (context.extension.packageJSON as { version?: string }).version?.trim();
	return version === undefined || version === '' ? 'не найдена' : version;
}

async function readComponents(
	context: vscode.ExtensionContext,
	config: vscode.WorkspaceConfiguration
): Promise<EnvironmentSummary['components']> {
	const states = await readComponentStates(context);
	return Promise.all(
		states.map(async (state) => ({
			title: state.spec.title,
			version: state.version,
			cachePath: await state.spec.cachePath(context),
			overridePath: state.overridden
				? config.get<string>(state.spec.pathSetting, '').trim() || undefined
				: undefined,
			autoloadOff: state.autoloadOff,
		}))
	);
}

async function findCestartAsync(roots: readonly string[]): Promise<string | undefined> {
	const fileName = cestartFileName();
	for (const base of roots) {
		for (const candidate of cestartCandidates(base, fileName)) {
			try {
				await fsp.access(candidate);
				return candidate;
			} catch {
				// пробуем следующий путь
			}
		}
	}
	return undefined;
}

/**
 * Асинхронно собирает сведения об окружении для вставки в обращение (0 `sync_fs`).
 */
export async function collectEnvironmentSummary(
	context: vscode.ExtensionContext
): Promise<EnvironmentSummary> {
	const config = projectConfiguration();
	const platformRoots = await platformInstallRootsAsync({
		configured: config.get<string>('platform.path', ''),
	});
	const [components, mcpVersion, optionalModules, platformInstallations, edt, racBinary, cestartPath] =
		await Promise.all([
			readComponents(context, config),
			readInstalledAgyPluginVersionAsync(),
			readSafeModulesSummaryAsync(config),
			describePlatformInstallationsAsync(platformRoots),
			findEdtInstallationsAsync(config.get<string>('edt.path', '')),
			resolvePlatformBinaryInRootsAsync(platformRoots, 'rac'),
			findCestartAsync(platformRoots),
		]);
	const edtSelected = pickEdtInstallation(edt.installations, config.get<string>('edt.version', ''));

	return {
		os: `${os.type()} ${os.release()}`,
		arch: os.arch(),
		editor: vscode.env.appName,
		editorVersion: vscode.version,
		remoteName: vscode.env.remoteName || undefined,
		workspaceTrusted: vscode.workspace.isTrusted,
		extensionVersion: readExtensionVersion(HOST_EXTENSION_ID) ?? fallbackExtensionVersion(context),
		mcpVersion,
		optionalModules,
		nodeVersion: process.versions.node,
		components,
		platformInstallations,
		cestartPath,
		racPath: racBinary,
		edtVersions: edt.installations.map((installation) => installation.version),
		edtCliPath: edtSelected?.cli,
	};
}

// ---------------------------------------------------------------------------
// Remote environment helpers
// ---------------------------------------------------------------------------

export function isRemoteEnvironment(): boolean {
	return vscode.env.remoteName !== undefined || vscode.env.uiKind === vscode.UIKind.Web;
}

export async function openLocalUrl(url: string): Promise<void> {
	const target = await vscode.env.asExternalUri(vscode.Uri.parse(url));
	await vscode.env.openExternal(target);
}

export async function confirmGuiCommandInRemote(commandTitle: string): Promise<boolean> {
	if (!isRemoteEnvironment()) {
		return true;
	}
	const answer = await vscode.window.showWarningMessage(
		`«${commandTitle}» запускает клиент 1С, а в удалённом окружении графической оболочки обычно нет. Пакетные команды (сборка, разбор, загрузка) работают.`,
		'Всё равно выполнить',
		'Отмена'
	);
	return answer === 'Всё равно выполнить';
}

export async function findFreePort(preferred: number, attempts = 20): Promise<number | undefined> {
	for (let port = preferred; port < preferred + attempts; port++) {
		const free = await new Promise<boolean>((resolve) => {
			const probe = net.createServer();
			probe.once('error', () => resolve(false));
			probe.once('listening', () => probe.close(() => resolve(true)));
			probe.listen(port, '127.0.0.1');
		});
		if (free) {
			return port;
		}
	}
	return undefined;
}
