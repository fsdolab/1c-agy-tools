/**
 * Каталоги установки и эффективная версия платформы 1С для проекта
 * (настройки проекта, `DT-INF/PROJECT.PMF` включая Схему B `cfg/*`, `1cestart.cfg`).
 *
 * @module runtime/platformConfig
 */

import { currentRoot } from '../workspace/activeProjectState';
import { projectConfiguration } from '../workspace/projectContextAdapter';
import {
	parseServerVersionMismatch,
	platformInstallRoots,
	readCestartDefaultVersion,
	readProjectPmfPlatformVersionInDir,
	readProjectPmfPlatformVersionInDirAsync,
	resolveEffectivePlatformVersion,
	type EffectivePlatformVersionInput,
	type ServerVersionMismatch,
} from './platformLocator';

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
 * Синхронно читает `Runtime-Version` из `DT-INF/PROJECT.PMF` проекта EDT
 * (проверяя корень и подпапки `cfg/*` Схемы B).
 */
export function readProjectPmfPlatformVersion(root: string | undefined): string | undefined {
	return readProjectPmfPlatformVersionInDir(root);
}

/**
 * Асинхронно читает `Runtime-Version` из `DT-INF/PROJECT.PMF` проекта EDT
 * (проверяя корень и подпапки `cfg/*` Схемы B, 0 `sync_fs`).
 */
export function readProjectPmfPlatformVersionAsync(root: string | undefined): Promise<string | undefined> {
	return readProjectPmfPlatformVersionInDirAsync(root);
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
