/**
 * Каталог, реестр, шаблоны и операции создания/пересоздания служебных файлов
 * проекта 1С:EDT / AGY (`0 *Sync(` вызовов, поддержка `AbortSignal`).
 *
 * @module serviceFiles/serviceFilesCatalog
 */

import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	AGT_HOOKS_REL_PATH,
	AGT_INFOBASE_LINKS_REL_PATH,
	AGT_PIPELINES_REL_PATH,
	HOOKS_SCHEMA,
	PIPELINES_SCHEMA,
	PROJECT_STATE_DIR,
} from '../../shared/projectStateDir';
import { DEFAULT_PATHS } from '../../shared/runtime/conventions';
import { BASE_DOTENV_FILE, newEnvironmentText } from '../../shared/runtime/envConfigStore';
import { DEBUG_TYPE } from '../debug/debugConstants';
import { resolveDebugSourceFieldsForFolder } from '../debug/native/core/debugLaunchConfig';
import { projectEnvironmentVariables } from '../launch/ibsrvCore';

// ---------------------------------------------------------------------------
// Schema URLs & defaults
// ---------------------------------------------------------------------------

export { HOOKS_SCHEMA, PIPELINES_SCHEMA };

/** Ключи клиента при прогоне тестов: тихий старт без регламентных заданий. */
export const TEST_ADDITIONAL =
	'/DisplayAllFunctions /L ru /DisableStartupDialogs /DisableStartupMessages /AllowExecuteScheduledJobs -Off';

export const HOOKS_DEFAULTS = {
	$schema: HOOKS_SCHEMA,
	version: 1 as const,
	hooks: {} as Record<string, unknown>,
};

export const PIPELINES_DEFAULTS = {
	$schema: PIPELINES_SCHEMA,
	version: 1 as const,
	pipelines: [] as unknown[],
};

export const INFOBASE_LINKS_DEFAULTS = {
	version: 1 as const,
	links: [] as unknown[],
};

export const VSCODE_LAUNCH_DEFAULTS = {
	version: '0.2.0',
	configurations: [
		{
			type: DEBUG_TYPE,
			request: 'launch',
			name: '1C-AGY: Отладка 1С (запуск)',
			rootProject: '${workspaceFolder}',
			debugServerHost: '127.0.0.1',
			debugServerPort: 1550,
			autoAttachTypes: ['ManagedClient', 'Server'],
		},
	],
};

export const DEFAULT_VRD_TEMPLATE = `<?xml version="1.0" encoding="UTF-8"?>
<point xmlns="http://v8.1c.ru/8.2/virtual-resource-system"
\t\txmlns:xs="http://www.w3.org/2001/XMLSchema"
\t\txmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
\t\tbase="/app"
\t\tib="Srvr=&quot;127.0.0.1&quot;;Ref=&quot;DEMOAI27&quot;;">
\t<ws pointEnableCommon="false"/>
\t<standardOdata enable="true"
\t\treuseSessions="autouse"
\t\tsessionMaxAge="20"
\t\tpoolSize="10"
\t\tpoolTimeout="5"/>
</point>
`;

// ---------------------------------------------------------------------------
// Templates & launch.json builder
// ---------------------------------------------------------------------------

export async function readTemplate(extensionPath: string, templateName: string): Promise<string> {
	return fs.readFile(path.join(extensionPath, 'resources', 'templates', templateName), 'utf8');
}

export interface LaunchConfigOption {
	id: string;
	label: string;
	description: string;
	configuration: Record<string, unknown>;
}

export const LAUNCH_OPTIONAL_CONFIGURATIONS: LaunchConfigOption[] = [
	{
		id: 'thinClient',
		label: 'Тонкий клиент (1С:Предприятие)',
		description: 'Запуск и отладка тонкого клиента 1С по RDBG (порт 1550)',
		configuration: {
			type: DEBUG_TYPE,
			request: 'launch',
			name: '1C-AGY: Отладка 1С (запуск)',
			rootProject: '${workspaceFolder}',
			debugServerHost: '127.0.0.1',
			debugServerPort: 1550,
			autoAttachTypes: ['ManagedClient', 'Server'],
		},
	},
	{
		id: 'webClient',
		label: 'Веб-клиент (HTTP-отладка)',
		description: 'Подключение к отладке веб-клиента по HTTP',
		configuration: {
			type: DEBUG_TYPE,
			request: 'attach',
			name: '1C-AGY: Отладка 1С (подключение)',
			rootProject: '${workspaceFolder}',
			debugServerHost: '127.0.0.1',
			debugServerPort: 1550,
			autoAttachTypes: ['WebClient', 'Server'],
		},
	},
];

export function mergeLaunchConfigurations(
	base: { version: string; configurations: Record<string, unknown>[] },
	selectedIds: readonly string[]
): { version: string; configurations: Record<string, unknown>[] } {
	const existingNames = new Set(
		base.configurations.map((item) => (typeof item.name === 'string' ? item.name : ''))
	);
	const merged = [...base.configurations];
	for (const option of LAUNCH_OPTIONAL_CONFIGURATIONS) {
		if (!selectedIds.includes(option.id)) {
			continue;
		}
		const name = typeof option.configuration.name === 'string' ? option.configuration.name : '';
		if (name && existingNames.has(name)) {
			continue;
		}
		merged.push(option.configuration);
		if (name) {
			existingNames.add(name);
		}
	}
	return {
		version: base.version,
		configurations: merged,
	};
}

async function pickLaunchConfigurations(): Promise<string[] | undefined> {
	const picked = await vscode.window.showQuickPick(
		LAUNCH_OPTIONAL_CONFIGURATIONS.map((option) => ({
			id: option.id,
			label: option.label,
			description: option.description,
			picked: option.id === 'thinClient',
		})),
		{
			canPickMany: true,
			title: 'Конфигурации запуска (.vscode/launch.json)',
			placeHolder: 'Выберите конфигурации отладки 1С',
			ignoreFocusOut: true,
		}
	);
	return picked?.map((item) => item.id);
}

export function buildInfobaseLinksJson(): string {
	return `${JSON.stringify(INFOBASE_LINKS_DEFAULTS, null, 2)}\n`;
}

export async function buildVscodeLaunchJson(nonInteractive = false, workspaceRoot?: string): Promise<string | undefined> {
	const selected = nonInteractive
		? LAUNCH_OPTIONAL_CONFIGURATIONS.map((option) => option.id)
		: await pickLaunchConfigurations();
	if (selected === undefined) {
		return undefined;
	}
	const obj = mergeLaunchConfigurations({ version: VSCODE_LAUNCH_DEFAULTS.version, configurations: [] }, selected);
	if (workspaceRoot) {
		try {
			const { fields } = await resolveDebugSourceFieldsForFolder(workspaceRoot, workspaceRoot, DEFAULT_PATHS.out);
			obj.configurations = obj.configurations.map((configuration) => ({
				...configuration,
				...fields,
			}));
		} catch {
			// При ошибке обхода оставляем базовые пути по умолчанию
		}
	}
	return `${JSON.stringify(obj, null, 4)}\n`;
}

// ---------------------------------------------------------------------------
// Service files registry
// ---------------------------------------------------------------------------

export interface ServiceFileSpec {
	id: string;
	relPath: string;
	templateName?: string;
	label: string;
	description: string;
	recommended: boolean;
}

export const SERVICE_FILES: ServiceFileSpec[] = [
	{
		id: 'gitignore',
		relPath: '.gitignore',
		templateName: 'gitignore.template',
		label: '.gitignore',
		description: 'исключения для проекта 1С/EDT',
		recommended: true,
	},
	{
		id: 'gitattributes',
		relPath: '.gitattributes',
		templateName: 'gitattributes.template',
		label: '.gitattributes',
		description: 'текст/бинарь для файлов 1С/EDT',
		recommended: true,
	},
	{
		id: 'infobaseLinks',
		relPath: AGT_INFOBASE_LINKS_REL_PATH,
		label: 'Привязки ИБ',
		description: '.agt/infobase-links.json — привязки информационных баз и подключения',
		recommended: true,
	},
	{
		id: 'environment',
		relPath: '.env',
		label: 'Осн. настройка окружения',
		description: 'переменные настроек окружения, файл .env',
		recommended: true,
	},
	{
		id: 'vscodeLaunch',
		relPath: '.vscode/launch.json',
		label: 'Отладка (launch.json)',
		description: '.vscode/launch.json — конфигурации запуска и отладки RDBG',
		recommended: false,
	},
	{
		id: 'edtProject',
		relPath: 'DT-INF/PROJECT.PMF',
		label: 'Манифест EDT (PROJECT.PMF)',
		description: 'DT-INF/PROJECT.PMF — метаданные проекта 1C:EDT',
		recommended: false,
	},
	{
		id: 'defaultVrd',
		relPath: 'default.vrd',
		label: 'Публикация HTTP (default.vrd)',
		description: 'default.vrd — дескриптор публикации веб-сервисов и OData 1С',
		recommended: false,
	},
	{
		id: 'hooks',
		relPath: AGT_HOOKS_REL_PATH,
		label: 'agt: hooks',
		description: '.agt/hooks.json — хуки pre/post/onError на команды расширения',
		recommended: false,
	},
	{
		id: 'pipelines',
		relPath: AGT_PIPELINES_REL_PATH,
		label: 'agt: pipelines',
		description: '.agt/pipelines.json — графы шагов: команды, оболочка, паузы',
		recommended: false,
	},
	{
		id: 'vaParams',
		relPath: 'tools/VAParams.json',
		templateName: 'tools/VAParams.json.template',
		label: 'Прогон тестов',
		description: 'tools/VAParams.json — параметры Vanessa Automation для прогона тестов',
		recommended: false,
	},
	{
		id: 'vaParamsInit',
		relPath: 'tools/VAParams.init.json',
		templateName: 'tools/VAParams.init.json.template',
		label: 'Инициализация данных',
		description: 'tools/VAParams.init.json — параметры Vanessa Automation для инициализации данных',
		recommended: false,
	},
	{
		id: 'yaxunit',
		relPath: 'tools/yaxunit.json',
		templateName: 'tools/yaxunit.json.template',
		label: 'Прогон тестов',
		description: 'tools/yaxunit.json — конфигурация YAxUnit',
		recommended: false,
	},
	{
		id: 'syntaxExcludes',
		relPath: 'tools/syntax-check-excludes.txt',
		templateName: 'tools/syntax-check-excludes.txt.template',
		label: 'Исключения',
		description: 'tools/syntax-check-excludes.txt — исключения синтаксического контроля',
		recommended: false,
	},
];

export function getServiceFileSpec(id: string): ServiceFileSpec | undefined {
	return SERVICE_FILES.find((spec) => spec.id === id);
}

function parameterRole(name: string): 'run' | 'init' | undefined {
	if (/^(?:VAParams|yaxunit)\.init\.json$/i.test(name)) {
		return 'init';
	}
	if (/^(?:VAParams|yaxunit)(?:\.ci)?\.json$/i.test(name)) {
		return 'run';
	}
	return undefined;
}

export function serviceFileLabel(relPath: string): string {
	const name = relPath.split('/').pop() ?? relPath;
	if (name === 'pipelines.json') {
		return 'agt: пайплайны';
	}
	if (name === '.project') {
		return 'Проект EDT (.project)';
	}
	const role = parameterRole(name);
	if (role === 'run') {
		return 'Прогон тестов';
	}
	if (role === 'init') {
		return 'Инициализация данных';
	}
	if (name === 'syntax-check-excludes.txt' || name === 'syntax-check-exception-file.txt') {
		return 'Исключения';
	}
	const spec = SERVICE_FILES.find((item) => (item.relPath.split('/').pop() ?? item.relPath) === name);
	if (spec) {
		return spec.label;
	}
	const id = /^(?:VAParams|yaxunit)\.([A-Za-z0-9_.-]+)\.json$/i.exec(name)?.[1];
	return id ?? name.replace(/\.json$/i, '');
}

// ---------------------------------------------------------------------------
// Discovery & classification
// ---------------------------------------------------------------------------

export const SKIP_DIRS = new Set(['src', 'build', '.git', '.metadata', 'node_modules']);
const DOTENV_TEMPLATES = new Set(['example', 'sample', 'template', 'dist']);
export const LOCAL_DOTENV_FILE = '.env.local';

export type ServiceFileKind =
	| 'infobaseLinks'
	| 'vscodeLaunch'
	| 'environment'
	| 'edtProject'
	| 'defaultVrd'
	| 'gitignore'
	| 'gitattributes'
	| 'hooks'
	| 'pipelines'
	| 'vanessa'
	| 'yaxunit'
	| 'syntax';

export interface DiscoveredServiceFile {
	kind: ServiceFileKind;
	relPath: string;
}

export interface ServiceFileRow {
	kind: ServiceFileKind;
	relPath: string;
	exists: boolean;
}

const VARIANT_STEMS: Partial<Record<ServiceFileKind, string>> = {
	vanessa: 'VAParams',
	yaxunit: 'yaxunit',
};

const SINGLE_FILES: { kind: ServiceFileKind; relPath: string }[] = [
	{ kind: 'infobaseLinks', relPath: AGT_INFOBASE_LINKS_REL_PATH },
	{ kind: 'vscodeLaunch', relPath: '.vscode/launch.json' },
	{ kind: 'edtProject', relPath: 'DT-INF/PROJECT.PMF' },
	{ kind: 'defaultVrd', relPath: 'default.vrd' },
	{ kind: 'gitignore', relPath: '.gitignore' },
	{ kind: 'gitattributes', relPath: '.gitattributes' },
	{ kind: 'hooks', relPath: AGT_HOOKS_REL_PATH },
	{ kind: 'pipelines', relPath: AGT_PIPELINES_REL_PATH },
	{ kind: 'syntax', relPath: 'tools/syntax-check-excludes.txt' },
];

function isEnvironmentName(name: string): boolean {
	if (name === '.env' || name === '.env.local') {
		return true;
	}
	if (!name.startsWith('.env.')) {
		return false;
	}
	const rest = name.slice('.env.'.length);
	const id = rest.endsWith('.local') ? rest.slice(0, -'.local'.length) : rest;
	return id.length > 0 && !DOTENV_TEMPLATES.has(id.toLowerCase()) && /^[A-Za-z0-9_.-]+$/.test(id);
}

export function classifyServiceFile(relPath: string): ServiceFileKind | undefined {
	const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
	const segments = normalized.split('/');
	if (segments.some((segment) => SKIP_DIRS.has(segment))) {
		return undefined;
	}
	const name = segments[segments.length - 1] ?? '';
	const atRoot = segments.length === 1;
	if (atRoot && name === '.gitignore') {
		return 'gitignore';
	}
	if (atRoot && name === '.gitattributes') {
		return 'gitattributes';
	}
	if (normalized === AGT_INFOBASE_LINKS_REL_PATH) {
		return 'infobaseLinks';
	}
	if (normalized === AGT_HOOKS_REL_PATH) {
		return 'hooks';
	}
	if (normalized === AGT_PIPELINES_REL_PATH) {
		return 'pipelines';
	}
	if (normalized === '.vscode/launch.json') {
		return 'vscodeLaunch';
	}
	if (normalized === 'DT-INF/PROJECT.PMF' || normalized.endsWith('/DT-INF/PROJECT.PMF') || name === '.project') {
		return 'edtProject';
	}
	if (name.toLowerCase() === 'default.vrd') {
		return 'defaultVrd';
	}
	if (atRoot && isEnvironmentName(name)) {
		return 'environment';
	}
	if (/^VAParams.*\.json$/i.test(name) || name === 'vanessaConf.json') {
		return 'vanessa';
	}
	if (/^yaxunit.*\.json$/i.test(name)) {
		return 'yaxunit';
	}
	if (/syntax-check.*\.txt$/i.test(name)) {
		return 'syntax';
	}
	return undefined;
}

export function discoverServiceFiles(relPaths: readonly string[]): DiscoveredServiceFile[] {
	const found: DiscoveredServiceFile[] = [];
	for (const relPath of relPaths) {
		const kind = classifyServiceFile(relPath);
		if (kind) {
			found.push({ kind, relPath: relPath.replace(/\\/g, '/') });
		}
	}
	return found.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

export async function scanServiceFiles(root: string, signal?: AbortSignal): Promise<DiscoveredServiceFile[]> {
	const found: string[] = [];
	await walkProjectDir(root, '', found, signal);
	if (signal?.aborted) {
		return [];
	}
	return discoverServiceFiles(found);
}

async function walkProjectDir(
	dir: string,
	prefix: string,
	found: string[],
	signal?: AbortSignal
): Promise<void> {
	if (signal?.aborted) {
		return;
	}
	let entries: Dirent[];
	try {
		entries = await fs.readdir(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (signal?.aborted) {
			return;
		}
		if (SKIP_DIRS.has(entry.name)) {
			continue;
		}
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			await walkProjectDir(path.join(dir, entry.name), rel, found, signal);
		} else if (entry.isFile()) {
			found.push(rel);
		}
	}
}

export function environmentFileRows(discovered: readonly DiscoveredServiceFile[]): ServiceFileRow[] {
	const rows = rowsOf('environment', discovered).filter((row) => {
		const name = row.relPath.split('/').pop() ?? '';
		return name === LOCAL_DOTENV_FILE || !name.endsWith('.local');
	});
	for (const relPath of [BASE_DOTENV_FILE]) {
		if (!rows.some((row) => row.relPath === relPath)) {
			rows.unshift({ kind: 'environment', relPath, exists: false });
		}
	}
	return rows;
}

function defaultPaths(kind: ServiceFileKind): readonly string[] {
	switch (kind) {
		case 'vanessa':
			return ['tools/VAParams.json', 'tools/VAParams.init.json'];
		case 'yaxunit':
			return ['tools/yaxunit.json'];
		case 'syntax':
			return ['tools/syntax-check-excludes.txt'];
		case 'infobaseLinks':
		case 'vscodeLaunch':
		case 'edtProject':
		case 'defaultVrd':
		case 'gitignore':
		case 'gitattributes':
		case 'hooks':
		case 'pipelines':
			return SINGLE_FILES.filter((file) => file.kind === kind).map((file) => file.relPath);
		case 'environment':
			return [];
		default: {
			const neverKind: never = kind;
			return neverKind;
		}
	}
}

export function rowsOf(kind: ServiceFileKind, discovered: readonly DiscoveredServiceFile[]): ServiceFileRow[] {
	const existing = discovered
		.filter((file) => file.kind === kind)
		.map((file) => file.relPath)
		.sort((a, b) => a.localeCompare(b, 'ru'));
	const known = new Set(existing);
	const defaults = kind === 'edtProject' && existing.length > 0
		? []
		: defaultPaths(kind).filter((relPath) => !known.has(relPath));
	return [
		...existing.map((relPath) => ({ kind, relPath, exists: true })),
		...defaults.map((relPath) => ({ kind, relPath, exists: false })),
	];
}

export function variantPath(kind: ServiceFileKind, id: string): string | undefined {
	const stem = VARIANT_STEMS[kind];
	if (!stem || !/^[A-Za-z0-9_.-]+$/.test(id)) {
		return undefined;
	}
	return `tools/${stem}.${id}.json`;
}

export function pathIsNotable(kind: ServiceFileKind, relPath: string): boolean {
	if (kind === 'environment' || kind === 'gitignore' || kind === 'gitattributes' || kind === 'defaultVrd') {
		return relPath.includes('/');
	}
	if (kind === 'infobaseLinks' || kind === 'hooks' || kind === 'pipelines') {
		return !relPath.startsWith(`${PROJECT_STATE_DIR}/`);
	}
	if (kind === 'vscodeLaunch') {
		return relPath !== '.vscode/launch.json';
	}
	if (kind === 'edtProject') {
		return relPath !== 'DT-INF/PROJECT.PMF' && relPath !== '.project';
	}
	return !relPath.startsWith('tools/');
}

const FILE_ORDER = [
	'.env',
	'.env.local',
	'infobase-links.json',
	'launch.json',
	'PROJECT.PMF',
	'.project',
	'default.vrd',
	'.gitignore',
	'.gitattributes',
	'VAParams.json',
	'VAParams.init.json',
	'yaxunit.json',
	'syntax-check-excludes.txt',
	'syntax-check-exception-file.txt',
	'hooks.json',
	'pipelines.json',
];

function fileOrder(relPath: string): number {
	const name = relPath.split('/').pop() ?? relPath;
	const index = FILE_ORDER.indexOf(name);
	return index === -1 ? FILE_ORDER.length : index;
}

export function sortServiceRows(rows: readonly ServiceFileRow[]): ServiceFileRow[] {
	return [...rows].sort((left, right) => {
		const order = fileOrder(left.relPath) - fileOrder(right.relPath);
		return order !== 0 ? order : left.relPath.localeCompare(right.relPath, 'ru');
	});
}

// ---------------------------------------------------------------------------
// File creation & recreation
// ---------------------------------------------------------------------------

const VA_TEMPLATE = 'tools/VAParams.json.template';
const YAXUNIT_TEMPLATE = 'tools/yaxunit.json.template';
const SYNTAX_TEMPLATE = 'tools/syntax-check-excludes.txt.template';

export function buildFileTemplate(name: string): string | undefined {
	if (/^VAParams\.init\.json$/i.test(name)) {
		return 'tools/VAParams.init.json.template';
	}
	if (/^VAParams(?:\.[A-Za-z0-9_.-]+)?\.json$/i.test(name)) {
		return VA_TEMPLATE;
	}
	if (/^yaxunit(?:\.[A-Za-z0-9_.-]+)?\.json$/i.test(name)) {
		return YAXUNIT_TEMPLATE;
	}
	if (name === 'syntax-check-excludes.txt') {
		return SYNTAX_TEMPLATE;
	}
	return undefined;
}

async function templateOrEmpty(extensionPath: string | undefined, templateName: string): Promise<string> {
	if (!extensionPath) {
		return '';
	}
	return readTemplate(extensionPath, templateName);
}

async function writeIfMissing(root: string, relPath: string, content: string): Promise<void> {
	const fullPath = path.join(root, relPath);
	try {
		await fs.access(fullPath);
		return;
	} catch {
		// Файла нет — создаём
	}
	await fs.mkdir(path.dirname(fullPath), { recursive: true });
	await fs.writeFile(fullPath, content, 'utf8');
}

export async function writeBuildFile(
	root: string,
	relPath: string,
	extensionPath: string | undefined
): Promise<void> {
	const normalized = relPath.replace(/\\/g, '/');
	const name = path.posix.basename(normalized);
	if (normalized === AGT_INFOBASE_LINKS_REL_PATH) {
		await writeIfMissing(root, normalized, buildInfobaseLinksJson());
		return;
	}
	if (normalized === '.vscode/launch.json') {
		const content = await buildVscodeLaunchJson(true);
		if (content !== undefined) {
			await writeIfMissing(root, normalized, content);
		}
		return;
	}
	if (normalized === AGT_HOOKS_REL_PATH) {
		await writeIfMissing(root, normalized, `${JSON.stringify(HOOKS_DEFAULTS, null, 4)}\n`);
		return;
	}
	if (normalized === AGT_PIPELINES_REL_PATH) {
		await writeIfMissing(root, normalized, `${JSON.stringify(PIPELINES_DEFAULTS, null, 4)}\n`);
		return;
	}
	if (name.toLowerCase() === 'default.vrd') {
		await writeIfMissing(root, normalized, DEFAULT_VRD_TEMPLATE);
		return;
	}
	if (name === '.gitignore') {
		await writeIfMissing(root, normalized, await templateOrEmpty(extensionPath, 'gitignore.template'));
		return;
	}
	if (name === '.gitattributes') {
		await writeIfMissing(root, normalized, await templateOrEmpty(extensionPath, 'gitattributes.template'));
		return;
	}
	const template = buildFileTemplate(name);
	if (template) {
		await writeIfMissing(root, normalized, await templateOrEmpty(extensionPath, template));
	}
}

export interface RecreateOptions {
	extensionPath: string | undefined;
}

type RecreateSource =
	| { kind: 'pipelineTemplates' }
	| { kind: 'infobaseLinks' }
	| { kind: 'vscodeLaunch' }
	| { kind: 'defaultVrd' }
	| { kind: 'environment' }
	| { kind: 'json'; value: () => object }
	| { kind: 'template'; template: string };

function sourceOf(relPath: string): RecreateSource | undefined {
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
			const exhaustive: never = kind;
			return exhaustive;
		}
	}
}

export function canRecreateServiceFile(relPath: string): boolean {
	return sourceOf(relPath) !== undefined;
}

export function recreatePicksParts(relPath: string): boolean {
	return sourceOf(relPath)?.kind === 'pipelineTemplates';
}

async function resolveRecreateText(
	source: Exclude<RecreateSource, { kind: 'pipelineTemplates' }>,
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
			const exhaustive: never = source;
			return exhaustive;
		}
	}
}

export async function recreateServiceFile(
	root: string,
	relPath: string,
	options: RecreateOptions
): Promise<boolean> {
	const source = sourceOf(relPath);
	if (!source) {
		return false;
	}
	if (source.kind === 'pipelineTemplates') {
		await vscode.commands.executeCommand('1c-agy-tools.pipelines.addTemplates');
		return false;
	}
	const text = await resolveRecreateText(source, root, options);
	if (text === undefined) {
		return false;
	}
	const fullPath = path.join(root, relPath);
	await fs.mkdir(path.dirname(fullPath), { recursive: true });
	await fs.writeFile(fullPath, text, 'utf8');
	return true;
}
