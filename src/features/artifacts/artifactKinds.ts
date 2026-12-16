/**
 * Виды бинарных файлов 1С: подпись, значок из дерева метаданных и команда разбора.
 * @module artifactKinds
 */

import * as path from 'node:path';

/** Бинарный файл 1С. */
export interface BinaryArtifactKind {
	/** Подпись вида файла */
	label: string;
	/** Значок из resources/metadata-tree-icons */
	icon?: string;
}

const KINDS: Record<string, BinaryArtifactKind> = {
	'.cf': {
		label: 'Конфигурация',
		icon: 'configuration.svg',
	},
	'.cfe': {
		label: 'Расширение конфигурации',
		icon: 'extension.svg',
	},
	'.epf': {
		label: 'Внешняя обработка',
		icon: 'dataProcessor.svg',
	},
	'.erf': {
		label: 'Внешний отчёт',
		icon: 'report.svg',
	},
	'.ospx': {
		label: 'Пакет',
		icon: 'package.svg',
	},
};

/**
 * Вид бинарного файла 1С по расширению имени.
 *
 * @param filePath - Путь к файлу
 * @returns Вид файла или undefined, если это не файл 1С
 */
export function binaryArtifactKind(filePath: string): BinaryArtifactKind | undefined {
	return KINDS[path.extname(filePath).toLowerCase()];
}
