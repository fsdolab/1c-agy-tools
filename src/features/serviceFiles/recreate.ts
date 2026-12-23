/**
 * Пересоздание лежащего служебного файла.
 *
 * Новое содержимое берётся из тех же шаблонов и значений по умолчанию, из которых
 * панель создаёт отсутствующий файл. Пайплайны целиком не перезаписываются:
 * в файл вставляются отмеченные типовые цепочки.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { newEnvironmentText } from '../../shared/environments';
import { projectEnvironmentVariables } from '../launch/projectEnvironmentVariables';
import { buildFileTemplate } from './buildFile';
import { classifyServiceFile } from './catalog';
import { DEFAULT_VRD_TEMPLATE, HOOKS_DEFAULTS } from './envDefaults';
import { buildInfobaseLinksJson, buildVscodeLaunchJson } from './envJsonBuilder';
import { getServiceFileSpec } from './registry';
import { readTemplate } from './templates';

/** Что нужно знать о проекте, чтобы собрать файл. */
export interface RecreateOptions {
	extensionPath: string | undefined;
}

type Source =
	| { kind: 'pipelineTemplates' }
	| { kind: 'infobaseLinks' }
	| { kind: 'vscodeLaunch' }
	| { kind: 'defaultVrd' }
	| { kind: 'environment' }
	| { kind: 'json'; value: () => object }
	| { kind: 'template'; template: string };

function sourceOf(relPath: string): Source | undefined {
	const kind = classifyServiceFile(relPath);
	const name = path.posix.basename(relPath.replace(/\\/g, '/'));
	switch (kind) {
		case undefined:
		case 'edtProject':
			return undefined;
		case 'infobaseLinks':
			return { kind: 'infobaseLinks' };
		case 'vscodeLaunch':
			return { kind: 'vscodeLaunch' };
		case 'defaultVrd':
			return { kind: 'defaultVrd' };
		case 'environment':
			return { kind: 'environment' };
		case 'hooks':
			return { kind: 'json', value: () => HOOKS_DEFAULTS };
		case 'pipelines':
			return { kind: 'pipelineTemplates' };
		case 'gitignore':
		case 'gitattributes': {
			const template = getServiceFileSpec(kind)?.templateName;
			return template ? { kind: 'template', template } : undefined;
		}
		case 'vanessa':
		case 'yaxunit':
		case 'syntax': {
			const template = buildFileTemplate(name);
			return template ? { kind: 'template', template } : undefined;
		}
		default: {
			const unknown: never = kind;
			return unknown;
		}
	}
}

/**
 * Есть ли у файла шаблон, из которого его можно пересоздать.
 *
 * @param relPath - Путь от корня проекта
 */
export function canRecreateServiceFile(relPath: string): boolean {
	return sourceOf(relPath) !== undefined;
}

/**
 * Пересоздание само спрашивает, что вставить в файл, и чужое в нём не трогает:
 * отдельное подтверждение не нужно.
 *
 * @param relPath - Путь от корня проекта
 */
export function recreatePicksParts(relPath: string): boolean {
	return sourceOf(relPath)?.kind === 'pipelineTemplates';
}

/**
 * Записывает файл заново.
 *
 * @param root - Корень проекта
 * @param relPath - Путь от корня проекта
 * @param options - Каталог расширения
 * @returns true, если файл пересоздан; false, если шаблона нет или выбор отменён
 */
export async function recreateServiceFile(root: string, relPath: string, options: RecreateOptions): Promise<boolean> {
	const source = sourceOf(relPath);
	if (!source) {
		return false;
	}
	if (source.kind === 'pipelineTemplates') {
		await vscode.commands.executeCommand('1c-agy-tools.pipelines.addTemplates');
		return false;
	}
	const text = await sourceText(source, root, options);
	if (text === undefined) {
		return false;
	}
	const fullPath = path.join(root, relPath);
	await fs.mkdir(path.dirname(fullPath), { recursive: true });
	await fs.writeFile(fullPath, text, 'utf8');
	return true;
}

async function sourceText(
	source: Exclude<Source, { kind: 'pipelineTemplates' }>,
	root: string,
	options: RecreateOptions
): Promise<string | undefined> {
	switch (source.kind) {
		case 'infobaseLinks':
			return buildInfobaseLinksJson();
		case 'vscodeLaunch':
			return buildVscodeLaunchJson(false, root);
		case 'defaultVrd':
			return DEFAULT_VRD_TEMPLATE;
		case 'environment':
			return newEnvironmentText(await projectEnvironmentVariables(root));
		case 'json':
			return `${JSON.stringify(source.value(), null, 4)}\n`;
		case 'template':
			if (!options.extensionPath) {
				throw new Error('Расширение не активировано, шаблоны недоступны');
			}
			return readTemplate(options.extensionPath, source.template);
		default: {
			const unknown: never = source;
			return unknown;
		}
	}
}
