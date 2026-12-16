/**
 * Раскладка пакета OneScript: описание пакета из packagedef.
 *
 * Описание читается без ожидания и запоминается до изменения файла.
 * @module oneScriptLayout
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parsePackagedef, type PackageManifest } from './packagedef';
import { directoryKey, PROJECT_FILE } from './projectLayout';

/** Каталог исходного кода пакета по соглашению. */
const DEFAULT_SOURCES = 'src';

/** Прочитанные описания: ключ {@link directoryKey} корня. */
const manifests = new Map<string, { mtimeMs: number; size: number; manifest: PackageManifest }>();

/**
 * Описание пакета из `packagedef` корня.
 *
 * @param root - Корень проекта
 * @returns undefined, если файла нет или он не читается
 */
export function readPackageManifest(root: string): PackageManifest | undefined {
	const file = path.join(root, PROJECT_FILE);
	const key = directoryKey(root);
	let stat: fs.Stats;
	try {
		stat = fs.statSync(file);
	} catch {
		manifests.delete(key);
		return undefined;
	}
	const cached = manifests.get(key);
	if (cached?.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
		return cached.manifest;
	}
	let text: string;
	try {
		text = fs.readFileSync(file, 'utf8');
	} catch {
		return undefined;
	}
	const manifest = parsePackagedef(text);
	manifests.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, manifest });
	return manifest;
}

/** Каталоги, по которым загрузчик библиотек OneScript находит классы и модули пакета. */
const PACKAGE_LOADER_DIRECTORIES = ['src/Классы', 'src/Модули', 'Классы', 'Модули', 'src/Classes', 'src/Modules', 'Classes', 'Modules'];

/**
 * Похож ли каталог без `packagedef` на пакет OneScript: в нём есть каталоги
 * классов или модулей загрузчика библиотек либо сценарии `.os` в корне или в `src`.
 *
 * @param dir - Каталог
 */
export function looksLikeOneScriptPackage(dir: string): boolean {
	if (PACKAGE_LOADER_DIRECTORIES.some((name) => fs.existsSync(path.join(dir, name)))) {
		return true;
	}
	return ['', DEFAULT_SOURCES].some((sub) => {
		try {
			return fs.readdirSync(path.join(dir, sub)).some((name) => name.toLowerCase().endsWith('.os'));
		} catch {
			return false;
		}
	});
}
