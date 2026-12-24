/**
 * Кэшированный поиск бинарников `rac` и `ras` в каталогах установки платформы 1С.
 *
 * Чистый Node-модуль без зависимости от `vscode`.
 *
 * @module clusters/engine/racBinaryLocator
 */

import {
	PLATFORM_PATH_SETTING_TITLE,
	platformBinaryFileName,
} from '../../../shared/runtime/platformLocator';
import { defaultRacRuntimeCache } from './racRuntimeCache';

/** Результат поиска бинарника `rac` или `ras`. */
export interface RacLookup {
	binary?: string;
	bases: string[];
}

/** Ищет утилиту `rac` в указанных каталогах платформы. */
export function findRac(
	roots: readonly string[],
	requestedVersion?: string,
	platform: NodeJS.Platform = process.platform
): RacLookup {
	return {
		binary: defaultRacRuntimeCache.findBinary(roots, 'rac', requestedVersion || undefined, platform),
		bases: [...roots],
	};
}

/** Ищет утилиту `ras` в указанных каталогах платформы. */
export function findRas(
	roots: readonly string[],
	requestedVersion?: string,
	platform: NodeJS.Platform = process.platform
): RacLookup {
	return {
		binary: defaultRacRuntimeCache.findBinary(roots, 'ras', requestedVersion || undefined, platform),
		bases: [...roots],
	};
}

/** Возвращает доступные версии платформы с установленным `rac` (по убыванию). */
export function listRacVersions(
	roots: readonly string[],
	platform: NodeJS.Platform = process.platform
): string[] {
	return defaultRacRuntimeCache.listVersions(roots, 'rac', platform);
}

/** Строит понятное сообщение при отсутствии бинарника `rac`. */
export function describeRacNotFound(lookup: RacLookup): string {
	const exeName = platformBinaryFileName('rac', process.platform);
	const locations = lookup.bases.length > 0 ? lookup.bases.join(', ') : 'каталоги установки не определены';
	return (
		`Утилита ${exeName} не найдена. Проверены каталоги: ${locations}. ` +
		`Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
	);
}
