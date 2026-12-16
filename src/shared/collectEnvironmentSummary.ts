/**
 * Собирает сводку окружения из настроек, кэша компонентов и найденных бинарей.
 */

import * as fssync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { resolveAntigravityPluginDir } from '../features/agy/agyCore';
import { evaluateOptionalModules, formatModulesSummaryLines } from '../features/agy/moduleAvailability';
import { findRac } from '../features/clusters/racLocator';
import { findCestart } from '../features/ibases/cestart';
import { readComponentStates } from './componentsRegistry';
import { parseDotEnv } from './dotEnv';
import { type EnvironmentSummary } from './environmentSummary';
import { currentRoot } from './workspaceProjects';
import { findEdtInstallations, pickEdtInstallation } from './edtLocator';
import { describePlatformInstallations } from './platformBinary';
import { projectPlatformRoots } from './platformSettings';
import { projectConfiguration } from './projectConfiguration';

const HOST_EXTENSION_ID = 'fsdolab.1c-agy-tools';

function readInstalledAgyPluginVersion(): string | undefined {
	const manifest = path.join(resolveAntigravityPluginDir(), 'plugin.json');
	if (!fssync.existsSync(manifest)) {
		return undefined;
	}
	try {
		const parsed = JSON.parse(fssync.readFileSync(manifest, 'utf8')) as { version?: string };
		return parsed.version?.trim() || 'установлен';
	} catch {
		return 'установлен';
	}
}

function readSafeModulesSummary(config: vscode.WorkspaceConfiguration): string[] {
	const root = currentRoot();
	let envRecord: Record<string, string | undefined> = {};
	if (root) {
		const envPath = path.join(root, '.env');
		if (fssync.existsSync(envPath)) {
			try {
				envRecord = Object.fromEntries(parseDotEnv(fssync.readFileSync(envPath, 'utf8')));
			} catch {
				envRecord = {};
			}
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

/**
 * Собирает сведения об окружении для вставки в обращение.
 *
 * @param context - Контекст расширения
 * @returns Промис, который разрешается сводкой
 */
export async function collectEnvironmentSummary(
	context: vscode.ExtensionContext
): Promise<EnvironmentSummary> {
	const config = projectConfiguration();
	const components = await readComponents(context, config);
	const platformRoots = projectPlatformRoots();
	const rac = findRac(platformRoots);
	const cestart = findCestart({ roots: platformRoots });
	const edt = findEdtInstallations(config.get<string>('edt.path', ''));
	const edtSelected = pickEdtInstallation(edt.installations, config.get<string>('edt.version', ''));

	return {
		os: `${os.type()} ${os.release()}`,
		arch: os.arch(),
		editor: vscode.env.appName,
		editorVersion: vscode.version,
		remoteName: vscode.env.remoteName || undefined,
		workspaceTrusted: vscode.workspace.isTrusted,
		extensionVersion: readExtensionVersion(HOST_EXTENSION_ID) ?? fallbackExtensionVersion(context),
		mcpVersion: readInstalledAgyPluginVersion(),
		optionalModules: readSafeModulesSummary(config),
		nodeVersion: process.versions.node,
		components,
		platformInstallations: describePlatformInstallations(platformRoots),
		cestartPath: cestart.binary,
		racPath: rac.binary,
		edtVersions: edt.installations.map((installation) => installation.version),
		edtCliPath: edtSelected?.cli,
	};
}

/**
 * Версия установленного расширения или undefined, если его нет.
 *
 * @param extensionId - Идентификатор расширения
 * @returns Версия или undefined
 */
function readExtensionVersion(extensionId: string): string | undefined {
	const extension = vscode.extensions.getExtension(extensionId);
	const version = (extension?.packageJSON as { version?: string } | undefined)?.version?.trim();
	return version === '' ? undefined : version;
}

/**
 * Версия этого расширения из контекста, если каталог расширений её не отдал.
 *
 * @param context - Контекст расширения
 * @returns Версия или «не найдена»
 */
function fallbackExtensionVersion(context: vscode.ExtensionContext): string {
	const version = (context.extension.packageJSON as { version?: string }).version?.trim();
	return version === undefined || version === '' ? 'не найдена' : version;
}

/**
 * Состояния загружаемых компонентов.
 *
 * @param context - Контекст расширения
 * @param config - Настройки расширения
 * @returns Список для сводки
 */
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
