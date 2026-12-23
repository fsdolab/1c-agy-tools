/**
 * Чистая логика настройки 1c-agy-plugin, .env, .antigravityignore/.geminiignore,
 * Python .venv (PEP 668 safe для Ubuntu 24.04+) и установки плагина в Antigravity IDE.
 * Не зависит от VS Code API и покрывается тестами Node.js.
 * @module agyCore
 */

import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/** Основные ключи `.env`, управляемые панелью AGY Control Center. */
export const AGY_ENV_KEYS = [
	'PROJECT_PREFIX',
	'EDT_PROJECT_SRC',
	'EDT_OUTPUT_DIR',
	'EDT_EXT_SRC',
	'EDT_EXT_OUTPUT_DIR',
	'KB_1C_ROOT',
	'1C_KB_ROOT',
	'SPPR_EXCHANGE_DIR',
	'ELEMENT_EXECUTOR_PATH',
	'VANESSA_AUTOMATION_EPF',
	'VANESSA_EXT_PATH',
	'PGHOST',
	'PGPORT',
	'PGDATABASE',
	'PGUSER',
	'PGPASSWORD',
	'ONEC_BIN_PATH',
	'EDT_CLI_PATH',
	'DEV_IB_CONNECTION',
	'DEV_IB_USER',
	'DEV_IB_PASSWORD',
	'PROTECTED_IB_PATTERNS',
	'RUNTIME_1C_ALLOWED_DBS',
	'RUNTIME_1C_EDT_PERSISTENT',
	'YAXUNIT_CONFIG_PATH',
	'PROJECT_LAYOUT',
	'GITLAB_URL',
	'GITLAB_GROUP_PATH',
	'GITLAB_REMOTE_PROTOCOL',
	'GITLAB_RUNNER_DIR',
	'GITLAB_RUNNER_TAG',
	'GITLAB_RUNNER_DOWNLOAD_URL',
] as const;

export interface EnabledMcpServersOption {
	rag_1c?: boolean;
	data_1c?: boolean;
	techlog_ch?: boolean;
	runtime_1c?: boolean;
}

/** Диапазон официального MCP Python SDK (v1 FastMCP / v2 MCPServer, защита от ломающего v3). */
export const MCP_PYTHON_PACKAGE_SPEC = 'mcp>=1.2,<3';

export interface PythonVenvPackagesOptions {
	rag?: boolean;
	dataConnector?: boolean;
	dataAnonymizeNer?: boolean;
	techlogCh?: boolean;
	runtime?: boolean;
}

/**
 * Формирует список pip-пакетов для изолированного `.venv` в зависимости от активных MCP-модулей.
 * `techlogCh` и `runtime` работают на stdlib + `mcp>=1.2,<3` без тяжёлых ML/БД-зависимостей.
 */
export function resolvePythonVenvPackages(options?: PythonVenvPackagesOptions): string[] {
	const packages: string[] = [MCP_PYTHON_PACKAGE_SPEC];
	if (options?.rag) {
		packages.push('psycopg2-binary', 'sentence-transformers');
	}
	if (options?.dataConnector && options?.dataAnonymizeNer) {
		packages.push('natasha');
	}
	return packages;
}

export interface InstallAgyPluginOptions {
	/** Абсолютный путь к Python внутри .venv (если настроен). */
	venvPythonPath?: string;
	/** Путь к `.env` проекта для передачи в env MCP-сервера. */
	projectEnvFile?: string;
	/** Платформа ОС (для выбора дефолтного python, если venvPythonPath не задан). */
	platform?: NodeJS.Platform;
	/**
	 * Управление регистрацией опциональных MCP-серверов в `mcp_config.json`.
	 * Если не задано — регистрируются все три сервера (обратная совместимость).
	 * Если ключ равен `false` — сервер не регистрируется (и удаляется при повторной установке),
	 * чтобы IDE не запускала неиспользуемые сервисы и агенты не падали в ошибки.
	 */
	enabledMcpServers?: EnabledMcpServersOption;
}

export interface InstallAgyPluginResult {
	targetDir: string;
	mcpConfigPath: string;
	installedFiles: number;
	registeredMcpServers: string[];
	skippedMcpServers: string[];
}

/**
 * Экранирует значение для `.env`, если оно содержит пробелы, `#`, кавычки или переводы строк.
 */
export function formatDotEnvValue(value: string): string {
	if (value === '') {
		return '';
	}
	if (/[\s#"\\']/.test(value)) {
		return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
	}
	return value;
}

/**
 * Обновляет существующий текст `.env`, сохраняя комментарии, пустые строки и
 * сторонние переменные. Новые ключи добавляются в конец файла.
 */
export function parseAndMergeDotEnv(
	existingText: string,
	updates: Readonly<Record<string, string | undefined>>
): string {
	const newline = existingText.includes('\r\n') ? '\r\n' : '\n';
	const lines = existingText ? existingText.split(/\r?\n/) : [];
	const handled = new Set<string>();
	const keyRegex = /^\s*([A-Za-z0-9_.-]+)\s*=/;

	const resultLines = lines.map((line) => {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) {
			return line;
		}
		const match = keyRegex.exec(line);
		if (!match) {
			return line;
		}
		const key = match[1];
		if (!(key in updates) || updates[key] === undefined) {
			return line;
		}
		handled.add(key);
		return `${key}=${formatDotEnvValue(updates[key] ?? '')}`;
	});

	const missingEntries = Object.entries(updates).filter(
		([key, val]) => val !== undefined && !handled.has(key)
	);

	if (missingEntries.length > 0) {
		while (resultLines.length > 0 && resultLines[resultLines.length - 1] === '') {
			resultLines.pop();
		}
		if (resultLines.length > 0) {
			resultLines.push('');
			resultLines.push('# 1C AGY Control Center');
		}
		for (const [key, val] of missingEntries) {
			resultLines.push(`${key}=${formatDotEnvValue(val ?? '')}`);
		}
	}

	const joined = resultLines.join(newline);
	return joined.endsWith(newline) || joined === '' ? joined : `${joined}${newline}`;
}

/**
 * Генерирует содержимое `.antigravityignore` / `.geminiignore` для проекта 1C:EDT,
 * исключая типовые объекты конфигурации, но оставляя собственные объекты с префиксом
 * проекта и Markdown-индекс метаданных.
 */
export function generateIgnoreFileContent(
	projectPrefix: string,
	edtProjectSrc = './src',
	edtOutputDir = './docs/metadata'
): string {
	const cleanSrc = edtProjectSrc.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
	const cleanDocs = edtOutputDir.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
	const prefix = projectPrefix.trim();

	const whitelistLines = [
		'# Исключения: собственные объекты с префиксом проекта и сгенерированная документация метаданных',
		`!${cleanSrc}/Configuration/**`,
	];
	if (prefix) {
		whitelistLines.push(`!${cleanSrc}/**/*${prefix}*`);
		whitelistLines.push(`!${cleanSrc}/**/*${prefix}*/**`);
	}
	whitelistLines.push(`!${cleanDocs}/**`, '!features/**', '!tests/**', '');

	return [
		'# Автоматически сгенерировано 1C: AGY Фабрика & Настройка',
		'# Исключаем массивные типовые каталоги EDT из индексации IDE, сохраняя доработки и Markdown-метаданные.',
		`${cleanSrc}/**/Forms/**/*.xml`,
		`${cleanSrc}/**/Templates/**/*.bin`,
		`${cleanSrc}/**/*.bin`,
		`${cleanSrc}/Catalogs/**`,
		`${cleanSrc}/Documents/**`,
		`${cleanSrc}/InformationRegisters/**`,
		`${cleanSrc}/AccumulationRegisters/**`,
		`${cleanSrc}/CommonModules/**`,
		`${cleanSrc}/Reports/**`,
		`${cleanSrc}/DataProcessors/**`,
		'.agt/edt-mcp-workspace/**',
		'.agt/xml-staging/**',
		'.agt/incremental-xml/**',
		'.agt/logs/**',
		'.agt/locks/**',
		'.agt/reports/**',
		'.agt/artifacts/**',
		'',
		...whitelistLines,
	].join('\n');
}

/**
 * Возвращает путь установки плагина `1c-agy-plugin` в Antigravity IDE (`~/.gemini/config/plugins/1c-agy-plugin`).
 */
export function resolveAntigravityPluginDir(homeDir: string = os.homedir()): string {
	return path.join(homeDir, '.gemini', 'config', 'plugins', '1c-agy-plugin');
}

/**
 * Возвращает путь к Python внутри виртуального окружения `.venv` (PEP 668 safe для Ubuntu 24.04+).
 */
export function getVenvPythonPath(venvDir: string, platform: NodeJS.Platform = process.platform): string {
	return platform === 'win32'
		? path.win32.join(venvDir, 'Scripts', 'python.exe')
		: path.posix.join(venvDir, 'bin', 'python');
}

/**
 * Системные команды Python по порядку приоритета для создания `.venv`.
 */
export function getSystemPythonCandidates(platform: NodeJS.Platform = process.platform): readonly string[] {
	return platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
}

async function copyDirectoryRecursive(srcDir: string, destDir: string): Promise<number> {
	await fs.mkdir(destDir, { recursive: true });
	const entries = await fs.readdir(srcDir, { withFileTypes: true });
	let count = 0;

	for (const entry of entries) {
		if (entry.name === '__pycache__' || entry.name === '.venv' || entry.name === 'venv') {
			continue;
		}
		const srcPath = path.join(srcDir, entry.name);
		const destPath = path.join(destDir, entry.name);
		if (entry.isDirectory()) {
			count += await copyDirectoryRecursive(srcPath, destPath);
		} else if (entry.isFile()) {
			await fs.copyFile(srcPath, destPath);
			count += 1;
		}
	}
	return count;
}

/**
 * Копирует встроенный плагин `resources/agy-plugin` в `~/.gemini/config/plugins/1c-agy-plugin`
 * и настраивает `mcp_config.json` на использование изолированного `.venv` Python.
 */
export async function installBundledAgyPlugin(
	bundledDir: string,
	targetDir: string = resolveAntigravityPluginDir(),
	options: InstallAgyPluginOptions = {}
): Promise<InstallAgyPluginResult> {
	if (!fssync.existsSync(bundledDir)) {
		throw new Error(`Каталог встроенного плагина не найден: ${bundledDir}`);
	}

	const installedFiles = await copyDirectoryRecursive(bundledDir, targetDir);
	const mcpConfigPath = path.join(targetDir, 'mcp_config.json');
	const serverScriptPath = path.join(targetDir, 'scripts', 'mcp_pgvector_server.py');
	const dataServerScriptPath = path.join(targetDir, 'scripts', 'mcp_1c_data_server.py');
	const techlogServerScriptPath = path.join(targetDir, 'scripts', 'mcp_techlog_ch_server.py');
	const runtimeServerScriptPath = path.join(targetDir, 'scripts', 'mcp_1c_runtime_server.py');

	let rawConfig: Record<string, unknown> = {};
	if (fssync.existsSync(mcpConfigPath)) {
		try {
			rawConfig = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')) as Record<string, unknown>;
		} catch {
			rawConfig = {};
		}
	}

	const mcpServers = (
		typeof rawConfig.mcpServers === 'object' && rawConfig.mcpServers !== null
			? { ...(rawConfig.mcpServers as Record<string, unknown>) }
			: {}
	);

	const platform = options.platform ?? process.platform;
	const pythonCommand = options.venvPythonPath?.trim()
		|| (platform === 'win32' ? 'python' : 'python3');

	const baseEnv: Record<string, string> = {};
	if (options.projectEnvFile?.trim()) {
		baseEnv.AGY_PROJECT_ENV = options.projectEnvFile.trim();
	}

	const enabledMap = options.enabledMcpServers;
	const shouldRegister = (key: keyof EnabledMcpServersOption): boolean =>
		enabledMap === undefined ? true : enabledMap[key] !== false;

	const serverSpecs: Array<{
		key: keyof EnabledMcpServersOption;
		scriptPath: string;
		flagEnv: string;
	}> = [
		{ key: 'rag_1c', scriptPath: serverScriptPath, flagEnv: 'RAG_1C_ENABLED' },
		{ key: 'data_1c', scriptPath: dataServerScriptPath, flagEnv: 'DATA_1C_ENABLED' },
		{ key: 'techlog_ch', scriptPath: techlogServerScriptPath, flagEnv: 'TECHLOG_CH_ENABLED' },
		{ key: 'runtime_1c', scriptPath: runtimeServerScriptPath, flagEnv: 'RUNTIME_1C_ENABLED' },
	];

	const registeredMcpServers: string[] = [];
	const skippedMcpServers: string[] = [];

	for (const spec of serverSpecs) {
		if (shouldRegister(spec.key)) {
			mcpServers[spec.key] = {
				command: pythonCommand,
				args: [spec.scriptPath],
				env: { ...baseEnv, [spec.flagEnv]: 'true' },
			};
			registeredMcpServers.push(spec.key);
		} else {
			delete mcpServers[spec.key];
			skippedMcpServers.push(spec.key);
		}
	}

	const updatedConfig = {
		...rawConfig,
		mcpServers,
	};
	await fs.writeFile(mcpConfigPath, `${JSON.stringify(updatedConfig, null, 2)}\n`, 'utf8');

	return {
		targetDir,
		mcpConfigPath,
		installedFiles,
		registeredMcpServers,
		skippedMcpServers,
	};
}

/**
 * Путь к общему указателю активного проекта (используется глобально запущенными MCP-серверами
 * Antigravity, когда процесс стартует с `cwd` внутри каталога плагина и без `workspace_root`).
 * Файл не содержит паролей или секретов — только пути к каталогу проекта и `.env`.
 */
export function resolveActiveProjectPointerPath(): string {
	return path.join(os.homedir(), '.1c-agy-tools', 'active-project-env.json');
}

/**
 * Атомарно записывает указатель на активный проект, если в нём существует файл `.env`.
 * Возвращает `false`, если `.env` не найден (файл-указатель в этом случае не перезаписывается).
 */
export async function writeActiveProjectEnvPointer(
	projectRoot: string,
	pointerPath: string = resolveActiveProjectPointerPath()
): Promise<boolean> {
	const trimmedRoot = projectRoot.trim();
	if (!trimmedRoot) {
		return false;
	}
	const resolvedRoot = path.resolve(trimmedRoot);
	const envPath = path.join(resolvedRoot, '.env');
	if (!fssync.existsSync(envPath)) {
		return false;
	}
	const payload = {
		workspaceRoot: resolvedRoot,
		envPath: path.resolve(envPath),
		updatedAt: new Date().toISOString(),
	};
	const dir = path.dirname(pointerPath);
	await fs.mkdir(dir, { recursive: true });
	const tmpPath = `${pointerPath}.tmp-${process.pid}-${Date.now()}`;
	await fs.writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
	await fs.rename(tmpPath, pointerPath);
	return true;
}
