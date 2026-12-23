/**
 * Каталоги установки и эффективная версия платформы 1С с учётом настройки проекта,
 * `DT-INF/PROJECT.PMF` и `1cestart.cfg`.
 *
 * @module platformSettings
 */

import * as fssync from 'node:fs';
import * as path from 'node:path';
import {
	parseServerVersionMismatch,
	platformInstallRoots,
	readCestartDefaultVersion,
	resolveEffectivePlatformVersion,
	type EffectivePlatformVersionInput,
	type ServerVersionMismatch,
} from './platformBinary';
import { projectConfiguration } from './projectConfiguration';
import { readEdtProjectMetadataSync } from './projectLayout';
import { currentRoot } from './workspaceProjects';

export {
	parseServerVersionMismatch,
	readCestartDefaultVersion,
	resolveEffectivePlatformVersion,
	type EffectivePlatformVersionInput,
	type ServerVersionMismatch,
};

/**
 * Каталоги установки платформы для проекта: настройка `platform.path` или найденные расширением.
 *
 * @param root - Корень проекта; по умолчанию текущий
 * @returns Каталоги по порядку проверки
 */
export function projectPlatformRoots(root: string | undefined = currentRoot()): string[] {
	return platformInstallRoots({ configured: projectConfiguration(root).get<string>('platform.path', '') });
}

/**
 * Читает `Runtime-Version` из `DT-INF/PROJECT.PMF` проекта EDT (проверяя корень и подпапки `cfg/*`).
 */
export function readProjectPmfPlatformVersion(root: string | undefined): string | undefined {
	if (!root) {
		return undefined;
	}
	const direct = readEdtProjectMetadataSync(root)?.runtimeVersion?.trim();
	if (direct) {
		return direct;
	}
	const cfgDir = path.join(root, 'cfg');
	try {
		if (!fssync.existsSync(cfgDir)) {
			return undefined;
		}
		for (const entry of fssync.readdirSync(cfgDir, { withFileTypes: true })) {
			if (!entry.isDirectory()) {
				continue;
			}
			const nested = readEdtProjectMetadataSync(path.join(cfgDir, entry.name))?.runtimeVersion?.trim();
			if (nested) {
				return nested;
			}
		}
	} catch {
		return undefined;
	}
	return undefined;
}

/**
 * Эффективная версия платформы для проекта/ИБ с приоритетом:
 * `ibLaunchVersion` → `v8iVersion` → `1c-agy-tools.platform.version` → `DT-INF/PROJECT.PMF` → `1cestart.cfg DefaultVersion`.
 */
export function projectPlatformVersion(
	root: string | undefined = currentRoot(),
	overrides: Pick<EffectivePlatformVersionInput, 'ibLaunchVersion' | 'v8iVersion'> = {}
): string | undefined {
	const settingVersion = projectConfiguration(root).get<string>('platform.version', '');
	return resolveEffectivePlatformVersion({
		ibLaunchVersion: overrides.ibLaunchVersion,
		v8iVersion: overrides.v8iVersion,
		settingVersion,
		projectPmfVersion: readProjectPmfPlatformVersion(root),
		cestartDefaultVersion: readCestartDefaultVersion(),
	});
}
