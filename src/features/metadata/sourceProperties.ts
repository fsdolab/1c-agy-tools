/**
 * Свойства исходного кода, которые подставляются в пути собранных файлов.
 *
 * @module sourceProperties
 */

import * as path from 'node:path';
import type * as vscode from 'vscode';
import { configurationDescriptorFile, externalDescriptorFile } from '../../shared/objectPaths';
import type { ExternalKind, SourceFormat } from '../../shared/projectLayout';
import { readEdtConfigurationProperties, readEdtExternalArtifactProperties } from './edtMdoParser';

const EDT_ONLY_PROPERTIES_ERROR = 'Чтение свойств поддерживается только для формата 1C:EDT (.mdo).';

/**
 * Читает имя или версию конфигурации или расширения.
 *
 * @param _context - Контекст расширения
 * @param workspaceRoot - Корень проекта
 * @param root - Каталог исходного кода относительно проекта и его формат
 * @param property - Свойство
 * @returns Значение, пустая строка, если оно не задано, либо текст ошибки
 */
export async function readSourceProperty(
	_context: vscode.ExtensionContext,
	workspaceRoot: string,
	root: { dir: string; format: SourceFormat },
	property: 'name' | 'version'
): Promise<{ value: string } | { error: string }> {
	if (root.format !== 'edt') {
		return { error: EDT_ONLY_PROPERTIES_ERROR };
	}
	const descriptor = configurationDescriptorFile({
		dir: path.resolve(workspaceRoot, root.dir),
		format: root.format,
		name: '',
		isExtension: false,
	});
	try {
		const dto = await readEdtConfigurationProperties(descriptor);
		const value = dto[property];
		return { value: typeof value === 'string' ? value.trim() : '' };
	} catch (error) {
		return { error: (error as Error).message };
	}
}

/**
 * Читает имя внешней обработки или отчёта из метаданных.
 *
 * @param _context - Контекст расширения
 * @param workspaceRoot - Корень проекта
 * @param root - Каталог объекта относительно проекта, формат, вид и имя описания
 * @returns Имя либо текст ошибки
 */
export async function readExternalName(
	_context: vscode.ExtensionContext,
	workspaceRoot: string,
	root: { dir: string; format: SourceFormat; kind: ExternalKind; file: string }
): Promise<{ value: string } | { error: string }> {
	if (root.format !== 'edt') {
		return { error: EDT_ONLY_PROPERTIES_ERROR };
	}
	const descriptor = externalDescriptorFile({ ...root, dir: path.resolve(workspaceRoot, root.dir) });
	try {
		const dto = await readEdtExternalArtifactProperties(descriptor);
		return { value: dto.name.trim() };
	} catch (error) {
		return { error: (error as Error).message };
	}
}
