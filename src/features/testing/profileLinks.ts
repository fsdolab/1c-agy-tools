import * as fs from 'node:fs/promises';
import * as fssync from 'node:fs';
import * as path from 'node:path';
import { parseDotEnv } from '../../shared/dotEnv';
import { AGT_INFOBASE_LINKS_REL_PATH, infobaseLinksFilePath } from '../../shared/projectStateDir';
import { DEFAULT_PATHS } from '../../shared/pathDefaults';
import { projectConfiguration } from '../../shared/projectConfiguration';
import { resolveConfigPath, vanessaReportSpec } from './projectTestConfig';

/** Связь конфигурации тестирования и запуска проекта. */
export interface ProfileLink {
	/** Короткое имя фреймворка / компонента. */
	short: string;
	/** Заголовок в отчёте проверки. */
	title: string;
	/** Связь настроена и готова. */
	ok: boolean;
	/** Строки отчёта проверки. */
	lines: string[];
	/** Относительный или абсолютный путь к файлу настроек, если используется. */
	file?: string;
}

const ORDER = ['vanessa', 'yaxunit', 'syntax-check'] as const;

/**
 * Проверяет связи конфигурации запуска и тестов проекта (`.agt/infobase-links.json`, `.env`, VA, YAxUnit, syntax-check).
 *
 * @param root - Корень проекта
 */
export async function profileLinks(root: string): Promise<ProfileLink[]> {
	const envMap = await readDotEnvSafe(root);
	const config = projectConfiguration(root);
	return [
		await infobaseLink(root, envMap),
		await vanessaLink(root, envMap, config.get<string>('test.path.vanessaSettings', '').trim()),
		await yaxunitLink(root, envMap, config.get<string>('test.path.yaxunitConfig', '').trim()),
		syntaxLink(root, envMap, config.get<string>('test.syntaxCheck.junitPath', '').trim(), config.get<string>('path.out', DEFAULT_PATHS.out)),
	];
}

/**
 * Текст проверки связей для терминала задачи.
 *
 * @param title - Заголовок (путь или название профиля)
 * @param links - Найденные связи
 */
export function formatProfileLinks(title: string, links: readonly ProfileLink[]): string {
	const lines = [shownProfilePath(title)];
	for (let index = 0; index < links.length; index++) {
		lines.push(...linkBranch(links[index], index === links.length - 1));
	}
	return lines.join('\n');
}

/**
 * Служебные файлы фреймворков прогона для первой строки вывода.
 *
 * @param links - Связи проекта
 * @param ids - Фреймворки прогона
 */
export function serviceFileClauses(links: readonly ProfileLink[], ids: readonly string[]): string[] {
	const wanted = new Set(ids);
	return ORDER
		.filter((id) => wanted.has(id))
		.map((id) => links.find((link) => link.short === shortOf(id)))
		.filter((link): link is ProfileLink => link !== undefined && link.file !== undefined)
		.map((link) => `${link.title}: ${link.file}`);
}

function shownProfilePath(file: string): string {
	if (path.isAbsolute(file) || file.startsWith('.') || file.includes('/') || file.includes('\\')) {
		return file;
	}
	return `./${file}`;
}

function shortOf(id: (typeof ORDER)[number]): string {
	switch (id) {
		case 'vanessa':
			return 'VA';
		case 'yaxunit':
			return 'YAxUnit';
		case 'syntax-check':
			return 'синтаксис';
		default: {
			const unknown: never = id;
			return unknown;
		}
	}
}

function linkBranch(link: ProfileLink, last: boolean): string[] {
	const branch = last ? '  └─ ' : '  ├─ ';
	const pad = last ? '     ' : '  │  ';
	const head = `${tone(`${branch}${link.title}`, link.ok)}  ${paint(link.ok)}`;
	return [
		head,
		...link.lines.map((line, index) => {
			const mark = index === link.lines.length - 1 ? '└─ ' : '├─ ';
			return tone(`${pad}${mark}${line}`, link.ok);
		}),
	];
}

function paint(ok: boolean): string {
	return ok ? '\u001b[32mесть\u001b[0m' : yellow('нет');
}

function tone(text: string, ok: boolean): string {
	return ok ? text : yellow(text);
}

function yellow(text: string): string {
	return `\u001b[33m${text}\u001b[0m`;
}

async function readDotEnvSafe(root: string): Promise<Map<string, string>> {
	const dotEnvPath = path.join(root, '.env');
	try {
		return parseDotEnv(await fs.readFile(dotEnvPath, 'utf8'), (n) => process.env[n]);
	} catch {
		return new Map();
	}
}

async function infobaseLink(root: string, envMap: Map<string, string>): Promise<ProfileLink> {
	const title = 'Информационная база';
	const linksFile = infobaseLinksFilePath(root);
	const parsedLinks = await readJsonFile(linksFile);
	const linksCount = parsedLinks !== 'missing' && parsedLinks !== 'bad' && Array.isArray(parsedLinks['links'])
		? parsedLinks['links'].length
		: 0;
	const envConn = envMap.get('DEV_IB_CONNECTION') ?? envMap.get('IB_CONNECTION') ?? envMap.get('ONEC_IB_CONNECTION');
	const lines: string[] = [];
	if (linksCount > 0) {
		lines.push(`файл  ${AGT_INFOBASE_LINKS_REL_PATH} (привязок: ${linksCount})`);
	}
	if (envConn?.trim()) {
		lines.push(`.env  DEV_IB_CONNECTION=${envConn.trim()}`);
	}
	if (lines.length === 0) {
		return {
			short: 'IB',
			title,
			ok: false,
			lines: [`нет привязок в ${AGT_INFOBASE_LINKS_REL_PATH} и DEV_IB_CONNECTION в .env`],
		};
	}
	return {
		short: 'IB',
		title,
		ok: true,
		...(linksCount > 0 ? { file: AGT_INFOBASE_LINKS_REL_PATH } : {}),
		lines,
	};
}

async function vanessaLink(root: string, envMap: Map<string, string>, settingPath: string): Promise<ProfileLink> {
	const title = 'Vanessa';
	const explicit = settingPath || envMap.get('VANESSA_SETTINGS_PATH')?.trim() || '';
	const candidate = explicit || (fssync.existsSync(path.join(root, 'tools', 'VAParams.json')) ? 'tools/VAParams.json' : '');
	if (!candidate) {
		return {
			short: 'VA',
			title,
			ok: true,
			lines: ['прямой запуск без VAParams.json (конфиг генерируется на лету)'],
		};
	}
	const parsed = await readJsonFile(resolveConfigPath(candidate, root));
	if (parsed === 'missing') {
		return { short: 'VA', title, ok: false, file: candidate, lines: [`файл  ${candidate}`, 'файл не найден'] };
	}
	if (parsed === 'bad') {
		return { short: 'VA', title, ok: false, file: candidate, lines: [`файл  ${candidate}`, 'файл не разобран'] };
	}
	const target = vanessaReportSpec(parsed);
	return target
		? { short: 'VA', title, ok: true, file: candidate, lines: [`файл  ${candidate}`, `отчёт  ${target.path}`] }
		: { short: 'VA', title, ok: true, file: candidate, lines: [`файл  ${candidate}`] };
}

async function yaxunitLink(root: string, envMap: Map<string, string>, settingPath: string): Promise<ProfileLink> {
	const title = 'YAxUnit';
	const explicit = settingPath || envMap.get('YAXUNIT_CONFIG_PATH')?.trim() || '';
	const candidate = explicit || (fssync.existsSync(path.join(root, 'tools', 'yaxunit.json')) ? 'tools/yaxunit.json' : '');
	if (!candidate) {
		return {
			short: 'YAxUnit',
			title,
			ok: true,
			lines: ['прямой запуск (конфиг и отчёт создаются во временном каталоге прогона)'],
		};
	}
	const parsed = await readJsonFile(resolveConfigPath(candidate, root));
	if (parsed === 'missing') {
		return { short: 'YAxUnit', title, ok: false, file: candidate, lines: [`файл  ${candidate}`, 'файл не найден'] };
	}
	if (parsed === 'bad') {
		return { short: 'YAxUnit', title, ok: false, file: candidate, lines: [`файл  ${candidate}`, 'файл не разобран'] };
	}
	const report = typeof parsed['reportPath'] === 'string' && parsed['reportPath'].length > 0 ? parsed['reportPath'] : undefined;
	return {
		short: 'YAxUnit',
		title,
		ok: true,
		file: candidate,
		lines: report ? [`файл  ${candidate}`, `отчёт  ${report}`] : [`файл  ${candidate}`],
	};
}

function syntaxLink(root: string, envMap: Map<string, string>, settingPath: string, outPath: string): ProfileLink {
	const title = 'Синтаксический контроль';
	const configured = settingPath || envMap.get('SYNTAX_CHECK_JUNIT_PATH')?.trim() || path.join(outPath, 'syntax-check', 'junit.xml');
	const abs = resolveConfigPath(configured, root);
	const exists = fssync.existsSync(abs);
	return {
		short: 'синтаксис',
		title,
		ok: true,
		lines: [exists ? `отчёт  ${configured}` : `ожидаемый отчёт  ${configured}`],
	};
}

function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

async function readJsonFile(filePath: string): Promise<Record<string, unknown> | 'missing' | 'bad'> {
	try {
		return JSON.parse(stripBom(await fs.readFile(filePath, 'utf8'))) as Record<string, unknown>;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'bad';
	}
}
