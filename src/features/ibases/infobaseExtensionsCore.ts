/**
 * Чистая Node-логика (без импорта `vscode`) обнаружения расширений конфигурации в ИБ,
 * планирования каталогов импорта (EDT Workspace, `cfe/` или независимый проект),
 * классификации статусов (`new` / `existing` / `conflict`) и валидации формы мастера.
 *
 * @module infobaseExtensionsCore
 */

import * as fssync from 'node:fs';
import * as path from 'node:path';
import { parseIbConnectionArgs } from '../repoSync/repoSyncCore';
import { sanitizeEdtProjectName, suggestExtensionSlug, type ProjectDeploymentLayout } from './edtWorkspaceLayout';

export interface DirectoryProbeOps {
	existsSync(targetPath: string): boolean;
	statSync(targetPath: string): { isDirectory(): boolean };
	readdirSync(targetPath: string): readonly unknown[];
}

/**
 * Возвращает `true`, если путь существует на диске и является файлом либо непустым каталогом
 * (пустые остаточные папки не считаются конфликтом перезаписи).
 */
export function isNonEmptyOrProjectDirectory(
	targetPath: string,
	ops: DirectoryProbeOps = fssync
): boolean {
	if (!targetPath || !targetPath.trim()) {
		return false;
	}
	try {
		if (!ops.existsSync(targetPath)) {
			return false;
		}
		const stat = ops.statSync(targetPath);
		if (!stat.isDirectory()) {
			return true;
		}
		return ops.readdirSync(targetPath).length > 0;
	} catch {
		return false;
	}
}

export type InfobaseImportMode = 'configuration' | 'extensions';

export type InfobaseExtensionRowStatus = 'new' | 'existing' | 'conflict';

export interface InfobaseExtensionRow {
	readonly extName: string;
	readonly projectName: string;
	readonly checked: boolean;
	readonly manualProjectName: boolean;
	readonly slug?: string;
	readonly isPrimary?: boolean;
	readonly status: InfobaseExtensionRowStatus;
	readonly existingPath?: string;
	readonly conflictReason?: string;
	readonly manualEntry?: boolean;
}

export interface BaseProjectOption {
	readonly id: string;
	readonly name: string;
	readonly edtProjectName: string;
	readonly solutionRoot: string;
	readonly configRoot: string;
	readonly edtWorkspaceDir: string;
	readonly defaultExtensionsDir: string;
	readonly hasCfeDir: boolean;
	readonly deploymentLayout?: ProjectDeploymentLayout;
	readonly runtimeVersion?: string;
	readonly linkedInfobaseName?: string;
	readonly linkedInfobaseConnect?: string;
	readonly existingExtensionNames: readonly string[];
	readonly existingExtensionProjectNames: readonly string[];
}

export interface ExtensionImportSpec {
	readonly extName: string;
	readonly projectName: string;
	readonly slug?: string;
	readonly isPrimary?: boolean;
}

export interface ExtensionImportPlanItem {
	readonly extName: string;
	readonly projectName: string;
	readonly projectDir: string;
	readonly baseProjectName?: string;
	readonly slug?: string;
}

export interface EdtExtensionsImportPlan {
	readonly edtWorkspaceDir: string;
	readonly targetExtensionsDir: string;
	readonly deploymentLayout?: ProjectDeploymentLayout;
	readonly baseProjectName?: string;
	readonly baseSolutionRoot?: string;
	readonly runtimeVersion?: string;
	readonly extensions: readonly ExtensionImportPlanItem[];
}

export interface IbSimpleCredentials {
	readonly user?: string;
	readonly password?: string;
}

function foldKey(value: string): string {
	return value.toLowerCase();
}

/**
 * Преобразует полную версию платформы (`8.3.27.2214` или `8.3.27`) в короткую EDT Runtime-Version (`8.3.27`).
 */
export function toEdtShortRuntimeVersion(version?: string): string | undefined {
	if (!version) {
		return undefined;
	}
	const trimmed = version.trim();
	if (!trimmed || trimmed.toLowerCase() === 'auto') {
		return undefined;
	}
	const match = /^(\d+\.\d+\.\d+)(?:\.\d+)?$/.exec(trimmed);
	return match ? match[1] : undefined;
}

/**
 * Формирует аргументы `1cv8 DESIGNER /DumpDBCfgList -AllExtensions /Out <log>`
 * (штатный способ получения списка расширений, используемый 1C:EDT).
 */
export function buildDesignerListExtensionsArgs(options: {
	readonly connect: string;
	readonly creds?: IbSimpleCredentials;
	readonly outLogPath: string;
}): string[] {
	const args = [
		'DESIGNER',
		'/DisableStartupDialogs',
		'/DisableStartupMessages',
		'/DisableSplash',
		...parseIbConnectionArgs(options.connect),
	];
	if (options.creds?.user?.trim()) {
		args.push('/N', options.creds.user.trim());
		if (options.creds.password) {
			args.push('/P', options.creds.password);
		}
	}
	args.push('/DumpDBCfgList', '-AllExtensions', '/Out', options.outLogPath);
	return args;
}

/**
 * Формирует аргументы `ibcmd extension list --db-path=<path>` для быстрого получения
 * списка расширений из файловой ИБ.
 */
export function buildIbcmdListExtensionsArgs(options: {
	readonly dbPath: string;
	readonly creds?: IbSimpleCredentials;
}): string[] {
	const args = ['extension', 'list', `--db-path=${options.dbPath}`];
	if (options.creds?.user?.trim()) {
		args.push(`--user=${options.creds.user.trim()}`);
		if (options.creds.password) {
			args.push(`--password=${options.creds.password}`);
		}
	}
	return args;
}

/**
 * Формирует аргументы пакетной выгрузки всех расширений в XML за один запуск `1cv8`.
 */
export function buildDesignerDumpAllExtensionsArgs(options: {
	readonly connect: string;
	readonly creds?: IbSimpleCredentials;
	readonly dumpDir: string;
	readonly outLogPath: string;
}): string[] {
	const args = [
		'DESIGNER',
		'/DisableStartupDialogs',
		'/DisableStartupMessages',
		'/DisableSplash',
		...parseIbConnectionArgs(options.connect),
	];
	if (options.creds?.user?.trim()) {
		args.push('/N', options.creds.user.trim());
		if (options.creds.password) {
			args.push('/P', options.creds.password);
		}
	}
	args.push('/DumpConfigToFiles', options.dumpDir, '-AllExtensions', '/Out', options.outLogPath);
	return args;
}

const VALID_EXTENSION_NAME_RE = /^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/;
const IBCMD_NAME_FIELD_RE = /^(?:name|имя)\s*:\s*([^\s,;]+)\s*$/i;
const DIAGNOSTIC_PREFIX_RE = /^(?:ошибка|предупреждение|error|warning|info|информация|использование|usage|1c:enterprise|инструменты|режим|параметры|список|выгрузка|загрузка)\b/i;

/**
 * Разбирает вывод `1cv8 /DumpDBCfgList -AllExtensions` (построчный список с UTF-8 BOM)
 * или `ibcmd extension list` (поля `name: ...` / `Имя: ...`), дедуплицирует и сортирует.
 */
export function parseInfobaseExtensionsOutput(raw: string): string[] {
	if (!raw) {
		return [];
	}
	const cleaned = raw.replace(/^\uFEFF/, '');
	const lines = cleaned.split(/\r?\n/);

	const kvMatches: string[] = [];
	const plainMatches: string[] = [];

	for (const originalLine of lines) {
		const line = originalLine.replace(/^\uFEFF/, '').trim();
		if (!line || /^[-=*_]+$/.test(line)) {
			continue;
		}
		const kv = IBCMD_NAME_FIELD_RE.exec(line);
		if (kv?.[1]) {
			kvMatches.push(kv[1].trim());
			continue;
		}
		if (line.includes(':')) {
			continue;
		}
		if (DIAGNOSTIC_PREFIX_RE.test(line)) {
			continue;
		}
		if (VALID_EXTENSION_NAME_RE.test(line)) {
			plainMatches.push(line);
		}
	}

	const source = kvMatches.length > 0 ? kvMatches : plainMatches;
	const seen = new Set<string>();
	const result: string[] = [];
	for (const name of source) {
		const key = foldKey(name);
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		result.push(name);
	}
	result.sort((a, b) => a.localeCompare(b, 'ru'));
	return result;
}

/**
 * Формирует имя EDT-проекта расширения по умолчанию:
 * `<БазовыйПроект>.<ИмяРасширения>` при наличии префикса, иначе `<ИмяРасширения>`.
 */
export function defaultExtensionProjectName(extName: string, basePrefix?: string): string {
	const safeExt = sanitizeEdtProjectName(extName, 'Extension');
	const trimmedPrefix = basePrefix?.trim();
	if (!trimmedPrefix) {
		return safeExt;
	}
	const safePrefix = sanitizeEdtProjectName(trimmedPrefix, '');
	return safePrefix ? `${safePrefix}.${safeExt}` : safeExt;
}

/**
 * Пересчитывает `projectName` только для тех строк, которые пользователь не правил вручную.
 */
export function recomputeExtensionProjectNames(
	rows: readonly InfobaseExtensionRow[],
	basePrefix?: string
): InfobaseExtensionRow[] {
	return rows.map((row) =>
		row.manualProjectName
			? row
			: {
					...row,
					projectName: defaultExtensionProjectName(row.extName, basePrefix),
				}
	);
}

/**
 * Читает `PROJECT_LAYOUT` (`grouped` / `flat`) из `<solutionRoot>/.env`, если файл существует.
 */
export function readProjectLayoutFromEnvFile(solutionRoot: string): ProjectDeploymentLayout | undefined {
	if (!solutionRoot?.trim()) {
		return undefined;
	}
	const envPath = path.join(path.resolve(solutionRoot), '.env');
	try {
		if (!fssync.existsSync(envPath)) {
			return undefined;
		}
		const content = fssync.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
		for (const rawLine of content.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line || line.startsWith('#') || !line.includes('=')) {
				continue;
			}
			const eqIdx = line.indexOf('=');
			const key = line.slice(0, eqIdx).trim();
			if (key !== 'PROJECT_LAYOUT') {
				continue;
			}
			let val = line.slice(eqIdx + 1).trim();
			if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
				val = val.slice(1, -1).trim();
			} else if (val.includes('#')) {
				val = val.slice(0, val.indexOf('#')).trim();
			}
			const norm = val.toLowerCase();
			if (norm === 'grouped' || norm === 'flat') {
				return norm;
			}
		}
	} catch {
		return undefined;
	}
	return undefined;
}

/**
 * Определяет раскладку базового проекта: Схема Б (`grouped`: `cfg/` + `cfe/<slug>/`)
 * или Схема А (`flat`: проекты прямо в корне Workspace EDT).
 */
export function detectBaseProjectDeploymentLayout(input: {
	readonly solutionRoot: string;
	readonly configRoot: string;
	readonly hasCfeDir?: boolean;
	readonly envProjectLayout?: string;
}): ProjectDeploymentLayout {
	const envNorm = input.envProjectLayout?.trim().toLowerCase();
	if (envNorm === 'grouped') {
		return 'grouped';
	}
	const solAbs = path.resolve(input.solutionRoot);
	const cfgAbs = path.resolve(input.configRoot);
	const rel = path.relative(solAbs, cfgAbs);
	if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
		const seg0 = rel.split(/[\\/]/)[0]?.toLowerCase();
		if (seg0 === 'cfg') {
			return 'grouped';
		}
	}
	if (input.hasCfeDir) {
		return 'grouped';
	}
	return 'flat';
}

function sameNormalizedDirPath(a: string, b: string): boolean {
	const na = path.resolve(a).replace(/[\\/]+$/, '');
	const nb = path.resolve(b).replace(/[\\/]+$/, '');
	return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/**
 * Определяет рабочую область 1C:EDT, целевой каталог для проектов расширений,
 * итоговую раскладку (`grouped` / `flat`) и имя базового проекта (`Base-Project`).
 */
export function resolveExtensionTargetLayout(
	baseProject: BaseProjectOption | undefined,
	customTargetDir?: string
): {
	readonly edtWorkspaceDir: string;
	readonly targetExtensionsDir: string;
	readonly deploymentLayout: ProjectDeploymentLayout;
	readonly baseProjectName?: string;
} {
	const trimmedCustom = customTargetDir?.trim();
	if (baseProject) {
		const baseProjectName = (baseProject.edtProjectName || baseProject.name).trim() || undefined;
		const edtWorkspaceDir = path.resolve(baseProject.edtWorkspaceDir);
		const baseLayout =
			baseProject.deploymentLayout ??
			detectBaseProjectDeploymentLayout({
				solutionRoot: baseProject.solutionRoot,
				configRoot: baseProject.configRoot,
				hasCfeDir: baseProject.hasCfeDir,
			});
		const defaultDir =
			baseLayout === 'grouped'
				? path.join(path.resolve(baseProject.solutionRoot), 'cfe')
				: path.resolve(baseProject.defaultExtensionsDir);
		const targetExtensionsDir = trimmedCustom ? path.resolve(trimmedCustom) : defaultDir;
		const deploymentLayout: ProjectDeploymentLayout =
			baseLayout === 'grouped' &&
			(!trimmedCustom ||
				sameNormalizedDirPath(targetExtensionsDir, defaultDir) ||
				path.basename(targetExtensionsDir).toLowerCase() === 'cfe')
				? 'grouped'
				: 'flat';
		return {
			edtWorkspaceDir,
			targetExtensionsDir,
			deploymentLayout,
			baseProjectName,
		};
	}

	const independentDir = trimmedCustom ? path.resolve(trimmedCustom) : '';
	return {
		edtWorkspaceDir: independentDir,
		targetExtensionsDir: independentDir,
		deploymentLayout: 'flat',
		baseProjectName: undefined,
	};
}

/**
 * Классифицирует список расширений из ИБ относительно существующих расширений проекта,
 * каталогов на диске и регистраций в `.metadata/`.
 * Сохраняет ручные правки имени проекта и вручную добавленные строки.
 */
export function classifyExtensionRows(input: {
	readonly ibExtensions: readonly string[];
	readonly mode: InfobaseImportMode;
	readonly basePrefix?: string;
	readonly deploymentLayout?: ProjectDeploymentLayout;
	readonly existingExtensionNames?: readonly string[];
	readonly existingExtensionProjectNames?: readonly string[];
	readonly targetExtensionsDir?: string;
	readonly edtWorkspaceDir?: string;
	readonly prevRows?: readonly InfobaseExtensionRow[];
	readonly dirExists?: (dir: string) => boolean;
	readonly isRegistered?: (wsDir: string, projectName: string) => boolean;
}): InfobaseExtensionRow[] {
	const existingExtKeys = new Set((input.existingExtensionNames ?? []).map((n) => foldKey(n.trim())));
	const existingProjKeys = new Set((input.existingExtensionProjectNames ?? []).map((n) => foldKey(n.trim())));
	const prevByExt = new Map<string, InfobaseExtensionRow>();
	for (const prev of input.prevRows ?? []) {
		prevByExt.set(foldKey(prev.extName.trim()), prev);
	}

	const combinedNames: Array<{ extName: string; manualEntry: boolean }> = [];
	const seen = new Set<string>();
	for (const raw of input.ibExtensions) {
		const extName = raw.trim();
		if (!extName) {
			continue;
		}
		const key = foldKey(extName);
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		combinedNames.push({ extName, manualEntry: false });
	}
	for (const prev of input.prevRows ?? []) {
		if (!prev.manualEntry) {
			continue;
		}
		const key = foldKey(prev.extName.trim());
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		combinedNames.push({ extName: prev.extName.trim(), manualEntry: true });
	}

	const targetDir = input.targetExtensionsDir?.trim() ? path.resolve(input.targetExtensionsDir.trim()) : '';
	const wsDir = input.edtWorkspaceDir?.trim() ? path.resolve(input.edtWorkspaceDir.trim()) : '';
	const isGrouped = input.deploymentLayout === 'grouped';
	const usedSlugs = new Set<string>();

	const rows: InfobaseExtensionRow[] = [];
	for (const item of combinedNames) {
		const key = foldKey(item.extName);
		const prev = prevByExt.get(key);
		const manualProjectName = Boolean(prev?.manualProjectName);
		const projectName =
			manualProjectName && prev?.projectName.trim()
				? prev.projectName.trim()
				: defaultExtensionProjectName(item.extName, input.basePrefix);
		const projKey = foldKey(projectName);
		const safeProjName = sanitizeEdtProjectName(projectName, 'Extension');
		const slug = isGrouped
			? suggestExtensionSlug(prev?.slug?.trim() || item.extName, usedSlugs)
			: prev?.slug;

		const isExistingInProject = existingExtKeys.has(key) || existingProjKeys.has(projKey);
		const targetPath = targetDir
			? isGrouped && slug
				? path.join(targetDir, slug, safeProjName)
				: path.join(targetDir, safeProjName)
			: undefined;
		const existsOnDisk = Boolean(targetPath && input.dirExists?.(targetPath));
		const registeredInEdt = Boolean(wsDir && input.isRegistered?.(wsDir, projectName));

		let status: InfobaseExtensionRowStatus = 'new';
		let existingPath: string | undefined;
		let conflictReason: string | undefined;

		if (isExistingInProject) {
			status = 'existing';
			existingPath = targetPath;
		} else if (existsOnDisk || registeredInEdt) {
			status = 'conflict';
			existingPath = targetPath;
			conflictReason =
				existsOnDisk && registeredInEdt
					? `Каталог и регистрация EDT «${projectName}» уже существуют`
					: existsOnDisk
						? `Каталог «${targetPath}» уже существует на диске`
						: `Проект «${projectName}» уже зарегистрирован в .metadata/`;
		}

		let checked: boolean;
		if (prev) {
			checked = prev.checked;
		} else if (input.mode === 'configuration') {
			checked = true;
		} else {
			checked = status === 'new';
		}

		rows.push({
			extName: item.extName,
			projectName,
			checked,
			manualProjectName,
			...(slug ? { slug } : {}),
			status,
			...(existingPath ? { existingPath } : {}),
			...(conflictReason ? { conflictReason } : {}),
			...(item.manualEntry ? { manualEntry: true } : {}),
		});
	}

	return rows;
}

/**
 * Переклассифицирует существующие строки таблицы (например, при смене базового проекта,
 * имени проекта или каталога назначения) без повторного запроса к ИБ.
 */
export function reclassifyExtensionRows(input: {
	readonly rows: readonly InfobaseExtensionRow[];
	readonly basePrefix?: string;
	readonly deploymentLayout?: ProjectDeploymentLayout;
	readonly existingExtensionNames?: readonly string[];
	readonly existingExtensionProjectNames?: readonly string[];
	readonly targetExtensionsDir?: string;
	readonly edtWorkspaceDir?: string;
	readonly dirExists?: (dir: string) => boolean;
	readonly isRegistered?: (wsDir: string, projectName: string) => boolean;
	readonly resetCheckedByStatus?: boolean;
}): InfobaseExtensionRow[] {
	const existingExtKeys = new Set((input.existingExtensionNames ?? []).map((n) => foldKey(n.trim())));
	const existingProjKeys = new Set((input.existingExtensionProjectNames ?? []).map((n) => foldKey(n.trim())));
	const targetDir = input.targetExtensionsDir?.trim() ? path.resolve(input.targetExtensionsDir.trim()) : '';
	const wsDir = input.edtWorkspaceDir?.trim() ? path.resolve(input.edtWorkspaceDir.trim()) : '';
	const isGrouped = input.deploymentLayout === 'grouped';
	const usedSlugs = new Set<string>();

	return input.rows.map((row) => {
		const projectName = row.manualProjectName
			? row.projectName
			: defaultExtensionProjectName(row.extName, input.basePrefix);
		const key = foldKey(row.extName.trim());
		const projKey = foldKey(projectName.trim());
		const safeProjName = sanitizeEdtProjectName(projectName, 'Extension');
		const slug = isGrouped
			? suggestExtensionSlug(row.slug?.trim() || row.extName, usedSlugs)
			: row.slug;
		const isExistingInProject = existingExtKeys.has(key) || existingProjKeys.has(projKey);
		const targetPath = targetDir
			? isGrouped && slug
				? path.join(targetDir, slug, safeProjName)
				: path.join(targetDir, safeProjName)
			: undefined;
		const existsOnDisk = Boolean(targetPath && input.dirExists?.(targetPath));
		const registeredInEdt = Boolean(wsDir && input.isRegistered?.(wsDir, projectName));

		let status: InfobaseExtensionRowStatus = 'new';
		let existingPath: string | undefined;
		let conflictReason: string | undefined;

		if (isExistingInProject) {
			status = 'existing';
			existingPath = targetPath;
		} else if (existsOnDisk || registeredInEdt) {
			status = 'conflict';
			existingPath = targetPath;
			conflictReason =
				existsOnDisk && registeredInEdt
					? `Каталог и регистрация EDT «${projectName}» уже существуют`
					: existsOnDisk
						? `Каталог «${targetPath}» уже существует на диске`
						: `Проект «${projectName}» уже зарегистрирован в .metadata/`;
		}

		const checked = input.resetCheckedByStatus ? status === 'new' : row.checked;
		return {
			...row,
			projectName,
			checked,
			...(slug ? { slug } : {}),
			status,
			existingPath,
			conflictReason,
		};
	});
}

/**
 * Формирует план импорта расширений в существующий базовый проект или в независимые проекты.
 */
export function planEdtExtensionsImport(input: {
	readonly baseProject?: BaseProjectOption;
	readonly customTargetDir?: string;
	readonly runtimeVersion?: string;
	readonly selectedExtensions: readonly ExtensionImportSpec[];
}): EdtExtensionsImportPlan {
	const layout = resolveExtensionTargetLayout(input.baseProject, input.customTargetDir);
	const extensions: ExtensionImportPlanItem[] = [];
	const seen = new Set<string>();
	const usedSlugs = new Set<string>();

	for (const spec of input.selectedExtensions) {
		const extName = spec.extName.trim();
		if (!extName) {
			continue;
		}
		const projectName = sanitizeEdtProjectName(
			spec.projectName.trim() || defaultExtensionProjectName(extName, layout.baseProjectName),
			'Extension'
		);
		const dedupKey = foldKey(extName);
		if (seen.has(dedupKey)) {
			continue;
		}
		seen.add(dedupKey);
		const slug =
			layout.deploymentLayout === 'grouped'
				? suggestExtensionSlug(spec.slug?.trim() || extName, usedSlugs)
				: undefined;
		const projectDir =
			layout.deploymentLayout === 'grouped' && slug
				? layout.targetExtensionsDir
					? path.join(layout.targetExtensionsDir, slug, projectName)
					: path.join(slug, projectName)
				: layout.targetExtensionsDir
					? path.join(layout.targetExtensionsDir, projectName)
					: projectName;
		extensions.push({
			extName,
			projectName,
			projectDir,
			...(layout.baseProjectName ? { baseProjectName: layout.baseProjectName } : {}),
			...(slug ? { slug } : {}),
		});
	}

	const shortVer = toEdtShortRuntimeVersion(input.runtimeVersion || input.baseProject?.runtimeVersion);
	return {
		edtWorkspaceDir: layout.edtWorkspaceDir,
		targetExtensionsDir: layout.targetExtensionsDir,
		deploymentLayout: layout.deploymentLayout,
		...(layout.baseProjectName ? { baseProjectName: layout.baseProjectName } : {}),
		...(input.baseProject ? { baseSolutionRoot: path.resolve(input.baseProject.solutionRoot) } : {}),
		...(shortVer ? { runtimeVersion: shortVer } : {}),
		extensions,
	};
}

export function validateEdtProjectNameString(value: string): string | undefined {
	const trimmed = value.trim();
	if (!trimmed) {
		return 'Укажите имя проекта';
	}
	if (trimmed === '.' || trimmed === '..' || trimmed.includes('..') || /[\\/]/.test(trimmed)) {
		return 'Имя проекта не должно содержать разделители пути или «..»';
	}
	if (/[<>:"|?*\x00-\x1f]/.test(trimmed)) {
		return 'Имя проекта содержит недопустимые символы';
	}
	return undefined;
}

export interface ValidateImportFormInput {
	readonly mode: InfobaseImportMode;
	readonly infobaseConnect?: string;
	readonly checkInfobaseSafety?: (connect: string) => string | undefined;
	readonly projectName?: string;
	readonly workspaceMode?: 'newWorkspace' | 'existingWorkspace';
	readonly deploymentLayout?: ProjectDeploymentLayout;
	readonly baseDir?: string;
	readonly isFlatWorkspaceRoot?: boolean;
	readonly baseProject?: BaseProjectOption;
	readonly customTargetDir?: string;
	readonly extensions: readonly InfobaseExtensionRow[];
	readonly allowOverwrite?: boolean;
	readonly dirExists?: (dir: string) => boolean;
	readonly isRegistered?: (wsDir: string, projectName: string) => boolean;
}

export interface ValidateImportFormResult {
	readonly valid: boolean;
	readonly errors: readonly string[];
	readonly warnings: readonly string[];
	readonly conflicts: readonly string[];
}

export const INDEPENDENT_EXTENSIONS_WARNING =
	'Если не выбрать базовый проект, то будут созданы независимые проекты расширений.';

/**
 * Выполняет полную валидацию параметров мастера перед запуском импорта.
 */
export function validateImportForm(input: ValidateImportFormInput): ValidateImportFormResult {
	const errors: string[] = [];
	const warnings: string[] = [];
	const conflicts: string[] = [];

	const connect = input.infobaseConnect?.trim() ?? '';
	if (!connect) {
		errors.push('Выберите информационную базу.');
	} else if (input.checkInfobaseSafety) {
		const safetyErr = input.checkInfobaseSafety(connect);
		if (safetyErr) {
			errors.push(safetyErr);
		}
	}

	const checked = input.extensions.filter((row) => row.checked);
	const seenProjectNames = new Map<string, string>();

	const cfgLayout: ProjectDeploymentLayout = input.deploymentLayout ?? 'flat';
	if (input.mode === 'configuration') {
		const projName = input.projectName?.trim() ?? '';
		const nameErr = validateEdtProjectNameString(projName);
		if (nameErr) {
			errors.push(`Имя основного проекта: ${nameErr}`);
		} else {
			seenProjectNames.set(foldKey(projName), projName);
		}

		const baseDir = input.baseDir?.trim() ?? '';
		if (!baseDir) {
			errors.push(
				input.workspaceMode === 'existingWorkspace'
					? 'Укажите существующую рабочую область 1C:EDT (.metadata/).'
					: 'Укажите родительский каталог для новой рабочей области 1C:EDT.'
			);
		} else if (input.workspaceMode === 'existingWorkspace' && input.isFlatWorkspaceRoot) {
			errors.push(
				'Выбранный каталог является плоским проектом EDT (.project в корне), а не рабочей областью (.metadata/).'
			);
		}

		if (baseDir && !nameErr) {
			const safeProj = sanitizeEdtProjectName(projName);
			const wsDir =
				input.workspaceMode === 'existingWorkspace'
					? path.resolve(baseDir)
					: path.resolve(baseDir, safeProj);
			const mainDir =
				cfgLayout === 'grouped' ? path.join(wsDir, 'cfg', safeProj) : path.join(wsDir, safeProj);
			if (input.dirExists?.(mainDir) || input.isRegistered?.(wsDir, projName)) {
				conflicts.push(projName);
			}
		}
	} else {
		if (!input.baseProject) {
			warnings.push(INDEPENDENT_EXTENSIONS_WARNING);
			if (!input.customTargetDir?.trim()) {
				errors.push('Укажите каталог рабочей области EDT для создания независимых проектов расширений.');
			} else if (input.isFlatWorkspaceRoot) {
				errors.push(
					'Выбранный каталог является плоским проектом EDT (.project в корне), а не рабочей областью (.metadata/).'
				);
			}
		}

		if (checked.length === 0) {
			errors.push('Выберите хотя бы одно расширение для импорта.');
		}
	}

	const layout =
		input.mode === 'extensions'
			? resolveExtensionTargetLayout(input.baseProject, input.customTargetDir)
			: (() => {
					const wsDir =
						input.baseDir?.trim() && input.projectName?.trim()
							? input.workspaceMode === 'existingWorkspace'
								? path.resolve(input.baseDir.trim())
								: path.resolve(input.baseDir.trim(), sanitizeEdtProjectName(input.projectName.trim()))
							: '';
					return {
						edtWorkspaceDir: wsDir,
						targetExtensionsDir: wsDir && cfgLayout === 'grouped' ? path.join(wsDir, 'cfe') : wsDir,
						deploymentLayout: cfgLayout,
					};
				})();

	const diskConflicts: string[] = [];
	const metadataOnlyConflicts: string[] = [];
	const usedSlugs = new Set<string>();
	for (const row of checked) {
		const extProjName = row.projectName.trim();
		const err = validateEdtProjectNameString(extProjName);
		if (err) {
			errors.push(`Проект расширения «${row.extName}»: ${err}`);
			continue;
		}
		const key = foldKey(extProjName);
		if (seenProjectNames.has(key)) {
			errors.push(`Дублируется имя проекта «${extProjName}» (расширение «${row.extName}»).`);
			continue;
		}
		seenProjectNames.set(key, extProjName);

		if (layout.targetExtensionsDir) {
			const safeExtProjName = sanitizeEdtProjectName(extProjName, 'Extension');
			const slug =
				layout.deploymentLayout === 'grouped'
					? suggestExtensionSlug(row.slug?.trim() || row.extName, usedSlugs)
					: undefined;
			const extDir =
				layout.deploymentLayout === 'grouped' && slug
					? path.join(layout.targetExtensionsDir, slug, safeExtProjName)
					: path.join(layout.targetExtensionsDir, safeExtProjName);
			const existsOnDisk = Boolean(input.dirExists?.(extDir));
			const registeredInEdt = Boolean(
				layout.edtWorkspaceDir && input.isRegistered?.(layout.edtWorkspaceDir, extProjName)
			);
			const isDiskConflict =
				existsOnDisk ||
				row.status === 'existing' ||
				(row.status === 'conflict' && !registeredInEdt);
			if (isDiskConflict) {
				diskConflicts.push(extProjName);
			} else if (registeredInEdt) {
				metadataOnlyConflicts.push(extProjName);
			}
		}
	}

	if (diskConflicts.length > 0 || metadataOnlyConflicts.length > 0) {
		for (const item of [...diskConflicts, ...metadataOnlyConflicts]) {
			if (!conflicts.includes(item)) {
				conflicts.push(item);
			}
		}
	}

	if (!input.allowOverwrite) {
		if (diskConflicts.length > 0) {
			const conflictDir = layout.targetExtensionsDir || layout.edtWorkspaceDir;
			const locationSuffix = conflictDir ? ` в «${conflictDir}»` : '';
			warnings.push(
				`Обнаружены существующие проекты${locationSuffix}: ${diskConflicts.map((c) => `«${c}»`).join(', ')}. Отметьте перезапись или переименуйте.`
			);
		} else if (conflicts.length > 0 && metadataOnlyConflicts.length === 0) {
			const conflictDir = layout.targetExtensionsDir || layout.edtWorkspaceDir;
			const locationSuffix = conflictDir ? ` в «${conflictDir}»` : '';
			warnings.push(
				`Обнаружены существующие проекты${locationSuffix}: ${conflicts.map((c) => `«${c}»`).join(', ')}. Отметьте перезапись или переименуйте.`
			);
		}
		if (metadataOnlyConflicts.length > 0) {
			warnings.push(
				`Проекты уже зарегистрированы в .metadata/ рабочей области «${layout.edtWorkspaceDir}» (на диске отсутствуют): ${metadataOnlyConflicts.map((c) => `«${c}»`).join(', ')}. Отметьте перезапись (автоматически отвяжет запись) или переименуйте.`
			);
		}
	}

	const blockedByConflict = conflicts.length > 0 && !input.allowOverwrite;
	return {
		valid: errors.length === 0 && !blockedByConflict,
		errors,
		warnings,
		conflicts,
	};
}

/**
 * Ищет подкаталог конкретного расширения внутри результата выгрузки `/DumpConfigToFiles -AllExtensions`.
 */
export function findDumpedExtensionDir(
	allExtDumpDir: string,
	extName: string,
	availableDirs: readonly string[]
): string | undefined {
	const key = foldKey(extName.trim());
	for (const entry of availableDirs) {
		if (foldKey(entry) === key) {
			return path.join(allExtDumpDir, entry);
		}
	}
	return undefined;
}

/**
 * Возвращает ключ кэша списка расширений по строке подключения и версии платформы.
 */
export function extensionListCacheKey(connect: string, platformVersion?: string): string {
	const normConnect = connect.trim().replace(/\s+/g, ' ').toLowerCase();
	return `${normConnect}|${(platformVersion ?? '').trim().toLowerCase()}`;
}

/** Таймаут по умолчанию для тяжёлых выгрузок конфигурации (ERP/КА): 60 минут. */
export const HEAVY_IB_DUMP_TIMEOUT_MS = 3_600_000;

/**
 * Выбирает базовый каталог для временного XML-стейджинга:
 * родительский каталог целевой рабочей области (на том же диске, с коротким путём,
 * чтобы не исчерпывать системный диск C: и не упираться в лимит MAX_PATH 260 на Windows).
 */
export function resolveStagingBaseDir(workspaceDir: string, fallbackTmpDir: string): string {
	const trimmed = workspaceDir?.trim();
	if (!trimmed) {
		return fallbackTmpDir;
	}
	const resolved = path.resolve(trimmed);
	const parent = path.dirname(resolved);
	if (!parent || parent === resolved) {
		return resolved;
	}
	return parent;
}

/**
 * Форматирует длительность в человекочитаемый вид (`45 с`, `3 мин 15 с`).
 */
export function formatElapsedDuration(ms: number): string {
	const totalSec = Math.max(0, Math.floor(ms / 1000));
	const minutes = Math.floor(totalSec / 60);
	const seconds = totalSec % 60;
	if (minutes === 0) {
		return `${seconds} с`;
	}
	return `${minutes} мин ${seconds} с`;
}

export interface DumpFailureDiagnostics {
	readonly operation: string;
	readonly exitCode: number;
	readonly timedOut: boolean;
	readonly cancelled: boolean;
	readonly output: string;
	readonly durationMs: number;
	readonly timeoutMs: number;
	readonly binary: string;
	readonly xmlDir: string;
	readonly dumpedFileCount?: number;
}

/**
 * Формирует подробное диагностическое сообщение при сбое выгрузки XML из ИБ
 * (отмена, таймаут, непустой лог 1С или пустой BOM-лог).
 */
export function formatDumpConfigFailure(params: DumpFailureDiagnostics): string {
	if (params.cancelled) {
		return 'Операция отменена пользователем.';
	}
	const elapsed = formatElapsedDuration(params.durationMs);
	const filesNote =
		typeof params.dumpedFileCount === 'number' && params.dumpedFileCount > 0
			? ` Успело выгрузиться файлов: ${params.dumpedFileCount}.`
			: '';
	if (params.timedOut) {
		const limitMin = Math.max(1, Math.round(params.timeoutMs / 60_000));
		return `${params.operation} превысила лимит ожидания (${limitMin} мин, прошло ${elapsed}).${filesNote} Увеличьте настройку «1c-agy-tools.edt.timeoutSeconds» для крупных конфигураций (ERP/КА).`;
	}
	const cleanedOutput = params.output.replace(/^\uFEFF/, '').trim();
	if (cleanedOutput) {
		return cleanedOutput;
	}
	return [
		`${params.operation} завершилась с кодом ${params.exitCode} (прошло ${elapsed}), лог 1С пуст.`,
		filesNote.trim(),
		`Бинарник: ${params.binary}.`,
		`Каталог выгрузки: ${params.xmlDir}.`,
		'Возможные причины для крупных ИБ (ERP/КА): нехватка свободного места на диске, превышение лимита длины пути Windows (260 символов), нехватка памяти/аварийное завершение 1cv8, неверные учётные данные/права администратора или отсутствие клиентской лицензии 1С.',
	]
		.filter(Boolean)
		.join(' ');
}
