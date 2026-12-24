/**
 * Загружаемые компоненты тестирования 1С:
 * - Vanessa Automation 1.2.043.1 (Pr-Mex/vanessa-automation)
 * - VanessaExt (lintest/VanessaExt)
 * @module vanessaComponent
 */

import * as fssync from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	cachedReleaseComponent,
	cachedReleaseTag,
	clearReleaseCache,
	ensureReleaseComponent,
	installBaseDir,
	resolveGithubToken,
	type ReleaseComponentSpec,
} from './runtime/componentDownloader';
import { projectConfiguration } from './workspace/projectContextAdapter';
import { currentRoot } from './workspace/activeProjectState';
import {
	findVanessaEpf,
	findVanessaExtBinary,
	PINNED_VANESSA_TAG,
} from './vanessaConfigBuilder';

export {
	buildVanessaParamsJson,
	findVanessaEpf,
	findVanessaExtBinary,
	needsXvfbWrapper,
	PINNED_VANESSA_TAG,
	type VanessaParamsInput,
} from './vanessaConfigBuilder';

const VANESSA_AUTOMATION_SPEC: ReleaseComponentSpec = {
	id: 'vanessaAutomation',
	gitlabProject: 'ai/agy/vanessa-automation',
	repoSlug: 'Pr-Mex/vanessa-automation',
	cacheSubdir: 'vanessa-automation',
	stampName: '.vanessa-automation.json',
	assetRegex: [/^vanessa-automation-single.*\.zip$/i, /^vanessa-automation.*\.zip$/i, /\.epf$/i],
	label: `Vanessa Automation ${PINNED_VANESSA_TAG}`,
	extract: true,
	pinnedTag: PINNED_VANESSA_TAG,
};

function vanessaExtAssetRegex(): RegExp[] {
	if (process.platform === 'win32') {
		return [/vanessaext.*win.*\.zip$/i, /vanessaext.*\.zip$/i, /\.zip$/i];
	}
	return [/vanessaext.*(linux|ubuntu).*\.zip$/i, /vanessaext.*\.zip$/i, /\.zip$/i];
}

const VANESSA_EXT_SPEC: ReleaseComponentSpec = {
	id: 'vanessaExt',
	gitlabProject: 'ai/agy/vanessa-ext',
	repoSlug: 'lintest/VanessaExt',
	cacheSubdir: 'vanessa-ext',
	stampName: '.vanessa-ext.json',
	assetRegex: vanessaExtAssetRegex(),
	label: 'VanessaExt',
	extract: true,
};

/**
 * Возвращает путь к файлу обработки Vanessa Automation 1.2.043.1 (`vanessa-automation-single.epf`).
 */
export async function ensureVanessaAutomation(
	context: vscode.ExtensionContext,
	root: string | undefined = currentRoot()
): Promise<string> {
	const config = projectConfiguration(root);
	const override = config.get<string>('components.path.vanessaAutomation', '').trim();
	if (override) {
		if (path.isAbsolute(override) && !fssync.existsSync(override)) {
			throw new Error(`1c-agy-tools.components.path.vanessaAutomation не найден: ${override}`);
		}
		return findVanessaEpf(override) ?? override;
	}

	if (!config.get<boolean>('components.autoload.vanessaAutomation', true)) {
		const cached = await cachedReleaseComponent(installBaseDir(context), VANESSA_AUTOMATION_SPEC);
		const epf = cached ? findVanessaEpf(cached.assetPath) : undefined;
		if (!epf) {
			throw new Error('Vanessa Automation 1.2.043.1 не загружена, а автозагрузка выключена.');
		}
		return epf;
	}

	const ensured = await ensureReleaseComponent(installBaseDir(context), VANESSA_AUTOMATION_SPEC, resolveGithubToken());
	const epf = findVanessaEpf(ensured.assetPath);
	if (!epf) {
		throw new Error(`В релизе Vanessa Automation ${ensured.tag} не найден файл .epf.`);
	}
	return epf;
}

/**
 * Возвращает путь к нативной компоненте VanessaExt (если настроена или загружена).
 */
export async function ensureVanessaExt(
	context: vscode.ExtensionContext,
	root: string | undefined = currentRoot()
): Promise<string | undefined> {
	const config = projectConfiguration(root);
	const override = config.get<string>('components.path.vanessaExt', '').trim();
	if (override) {
		if (path.isAbsolute(override) && !fssync.existsSync(override)) {
			throw new Error(`1c-agy-tools.components.path.vanessaExt не найден: ${override}`);
		}
		return findVanessaExtBinary(override) ?? override;
	}

	if (!config.get<boolean>('components.autoload.vanessaExt', true)) {
		const cached = await cachedReleaseComponent(installBaseDir(context), VANESSA_EXT_SPEC);
		return cached ? findVanessaExtBinary(cached.assetPath) : undefined;
	}

	const ensured = await ensureReleaseComponent(installBaseDir(context), VANESSA_EXT_SPEC, resolveGithubToken());
	return findVanessaExtBinary(ensured.assetPath) ?? ensured.assetPath;
}

export async function downloadVanessaAutomation(context: vscode.ExtensionContext): Promise<string> {
	const ensured = await ensureReleaseComponent(installBaseDir(context), VANESSA_AUTOMATION_SPEC, resolveGithubToken());
	return ensured.assetPath;
}

export async function cachedVanessaAutomationTag(context: vscode.ExtensionContext): Promise<string | undefined> {
	return cachedReleaseTag(installBaseDir(context), VANESSA_AUTOMATION_SPEC);
}

export async function cachedVanessaAutomationPath(context: vscode.ExtensionContext): Promise<string | undefined> {
	return (await cachedReleaseComponent(installBaseDir(context), VANESSA_AUTOMATION_SPEC))?.assetPath;
}

export async function clearVanessaAutomationCache(context: vscode.ExtensionContext): Promise<void> {
	await clearReleaseCache(installBaseDir(context), VANESSA_AUTOMATION_SPEC);
}

export async function downloadVanessaExt(context: vscode.ExtensionContext): Promise<string> {
	const ensured = await ensureReleaseComponent(installBaseDir(context), VANESSA_EXT_SPEC, resolveGithubToken());
	return ensured.assetPath;
}

export async function cachedVanessaExtTag(context: vscode.ExtensionContext): Promise<string | undefined> {
	return cachedReleaseTag(installBaseDir(context), VANESSA_EXT_SPEC);
}

export async function cachedVanessaExtPath(context: vscode.ExtensionContext): Promise<string | undefined> {
	return (await cachedReleaseComponent(installBaseDir(context), VANESSA_EXT_SPEC))?.assetPath;
}

export async function clearVanessaExtCache(context: vscode.ExtensionContext): Promise<void> {
	await clearReleaseCache(installBaseDir(context), VANESSA_EXT_SPEC);
}
