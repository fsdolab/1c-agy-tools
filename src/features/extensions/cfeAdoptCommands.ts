/**
 * Команды VS Code для нативного заимствования объектов метаданных 1C:EDT в CFE-расширение
 * и генерации методов-перехватчиков BSL (`&Перед`, `&После`, `&Вместо`, `&ИзменениеИКонтроль`).
 * @module cfeAdoptCommands
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { MetadataLeafTreeItem } from '../metadata/metadataTreeView';
import {
	adoptObjectToEdtExtension,
	allowedInterceptKindsForMethod,
	buildMethodInterceptSnippet,
	discoverEdtExtensionsInRoots,
	findExistingIntercept,
	findMethodAtLine,
	getAvailableModulesForObjectKind,
	parseBslMethods,
	parseExtensionConfigurationMdo,
	resolveBslLocationInEdt,
	type BslParsedMethod,
	type CfeInterceptKind,
	type CfeModuleFileKind,
	type CfeObjectLocation,
	type EdtExtensionInfo,
} from './cfeAdoptCore';

const INTERCEPT_LABELS: Readonly<
	Record<CfeInterceptKind, { annotationRu: string; detail: string }>
> = {
	Before: {
		annotationRu: 'Перед',
		detail: 'Выполнить код перехватчика перед базовым методом',
	},
	After: {
		annotationRu: 'После',
		detail: 'Выполнить код перехватчика после базового метода',
	},
	Around: {
		annotationRu: 'Вместо',
		detail: 'Переопределить метод с вызовом ПродолжитьВызов()',
	},
	ChangeAndValidate: {
		annotationRu: 'ИзменениеИКонтроль',
		detail: 'Изменить код метода с директивами #Вставка / #Удаление',
	},
};

const MODULE_KIND_TITLES: Readonly<Record<CfeModuleFileKind, string>> = {
	Module: 'Модуль',
	ObjectModule: 'Модуль объекта',
	ManagerModule: 'Модуль менеджера',
	RecordSetModule: 'Модуль набора записей',
	ValueManagerModule: 'Модуль менеджера значения',
	CommandModule: 'Модуль команды',
	FormModule: 'Модуль формы',
};

const DIRECT_ADOPT_SINGLE_MODULE_KINDS = new Set([
	'CommonModule',
	'HTTPService',
	'WebService',
	'Bot',
]);

const COLLECTION_DIR_TO_OBJECT_KIND: Readonly<Record<string, string>> = {
	CommonModules: 'CommonModule',
	Documents: 'Document',
	Catalogs: 'Catalog',
	InformationRegisters: 'InformationRegister',
	AccumulationRegisters: 'AccumulationRegister',
	AccountingRegisters: 'AccountingRegister',
	CalculationRegisters: 'CalculationRegister',
	Reports: 'Report',
	DataProcessors: 'DataProcessor',
	Constants: 'Constant',
	ExchangePlans: 'ExchangePlan',
	BusinessProcesses: 'BusinessProcess',
	Tasks: 'Task',
	ChartsOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
	ChartsOfAccounts: 'ChartOfAccounts',
	ChartsOfCalculationTypes: 'ChartOfCalculationTypes',
	DocumentJournals: 'DocumentJournal',
	Enums: 'Enum',
	FilterCriteria: 'FilterCriterion',
	SettingsStorages: 'SettingsStorage',
	HTTPServices: 'HTTPService',
	WebServices: 'WebService',
	Bots: 'Bot',
	CommonForms: 'CommonForm',
	CommonCommands: 'CommonCommand',
	DefinedTypes: 'DefinedType',
	IntegrationServices: 'IntegrationService',
	Roles: 'Role',
	CommonAttributes: 'CommonAttribute',
	EventSubscriptions: 'EventSubscription',
	ScheduledJobs: 'ScheduledJob',
	SessionParameters: 'SessionParameter',
	FunctionalOptions: 'FunctionalOption',
	StyleItems: 'StyleItem',
};

interface EdtConfigurationRoot {
	readonly name: string;
	readonly srcRoot: string;
	readonly configurationMdoPath: string;
}

function getWorkspaceSearchRoots(): string[] {
	const roots: string[] = [];
	const seen = new Set<string>();
	for (const folder of vscode.workspace.workspaceFolders ?? []) {
		const fsPath = path.resolve(folder.uri.fsPath);
		const key = process.platform === 'win32' ? fsPath.toLowerCase() : fsPath;
		if (!seen.has(key)) {
			seen.add(key);
			roots.push(fsPath);
		}
	}
	return roots;
}

async function fileExists(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

async function discoverExtensionsWithFallback(anchorPath?: string): Promise<EdtExtensionInfo[]> {
	const searchRoots = getWorkspaceSearchRoots();
	let extensions = await discoverEdtExtensionsInRoots(searchRoots);
	if (extensions.length === 0 && anchorPath) {
		const extraRoots: string[] = [];
		for (const root of searchRoots) {
			const hasDirectEdt = await fileExists(path.join(root, 'src', 'Configuration', 'Configuration.mdo'));
			if (hasDirectEdt) {
				extraRoots.push(path.dirname(root));
			}
		}
		if (extraRoots.length > 0) {
			extensions = await discoverEdtExtensionsInRoots(extraRoots);
		}
	}
	return extensions;
}

async function discoverBaseConfigurations(searchRoots: readonly string[]): Promise<EdtConfigurationRoot[]> {
	const results: EdtConfigurationRoot[] = [];
	const seen = new Set<string>();
	const skipDirs = new Set([
		'.git',
		'node_modules',
		'build',
		'out',
		'.metadata',
		'backups',
		'dist',
		'oscript_modules',
		'target',
	]);

	const checkMdo = async (mdoPath: string): Promise<boolean> => {
		const resolved = path.resolve(mdoPath);
		const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
		if (seen.has(key)) {
			return true;
		}
		let text: string;
		try {
			text = await fs.readFile(resolved, 'utf8');
		} catch {
			return false;
		}
		seen.add(key);
		if (parseExtensionConfigurationMdo(text, resolved)) {
			return true;
		}
		const nameMatch = /<name\b[^>]*>([^<]*)<\/name>/i.exec(text);
		const srcRoot = path.dirname(path.dirname(resolved));
		const name = nameMatch?.[1]?.trim() || path.basename(path.dirname(srcRoot));
		results.push({ name, srcRoot, configurationMdoPath: resolved });
		return true;
	};

	const walk = async (dir: string, depth: number): Promise<void> => {
		const foundSrc = await checkMdo(path.join(dir, 'src', 'Configuration', 'Configuration.mdo'));
		if (depth === 0 && !foundSrc) {
			await checkMdo(path.join(dir, 'Configuration', 'Configuration.mdo'));
		}
		if (depth >= 4) {
			return;
		}
		let entries: Array<import('node:fs').Dirent>;
		try {
			entries = await fs.readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (!entry.isDirectory() || entry.name.startsWith('.') || skipDirs.has(entry.name)) {
				continue;
			}
			if (foundSrc && entry.name.toLowerCase() === 'src') {
				continue;
			}
			await walk(path.join(dir, entry.name), depth + 1);
		}
	};

	for (const root of searchRoots) {
		await walk(path.resolve(root), 0);
	}

	return results.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

async function pickExtension(
	extensions: readonly EdtExtensionInfo[],
	placeHolder: string
): Promise<EdtExtensionInfo | undefined> {
	if (extensions.length === 0) {
		return undefined;
	}
	if (extensions.length === 1) {
		return extensions[0];
	}
	const picked = await vscode.window.showQuickPick(
		extensions.map((ext) => ({
			label: ext.name,
			description: ext.namePrefix ? `Префикс: ${ext.namePrefix}` : undefined,
			detail: path.dirname(ext.srcRoot),
			ext,
		})),
		{ placeHolder }
	);
	return picked?.ext;
}

async function pickMethodFromList(
	methods: readonly BslParsedMethod[],
	placeHolder: string
): Promise<BslParsedMethod | undefined> {
	const picked = await vscode.window.showQuickPick(
		methods.map((method) => ({
			label: method.name,
			description: `${method.kind === 'Procedure' ? 'Процедура' : 'Функция'}(${method.params.map((p) => p.raw).join(', ')})`,
			detail: method.directives.length > 0 ? method.directives.join(' ') : undefined,
			method,
		})),
		{ placeHolder, matchOnDescription: true }
	);
	return picked?.method;
}

async function pickInterceptKind(
	method: BslParsedMethod,
	existingBslText: string
): Promise<CfeInterceptKind | undefined> {
	const allowed = allowedInterceptKindsForMethod(method);
	const items = allowed.map((kind) => {
		const meta = INTERCEPT_LABELS[kind];
		const existing = findExistingIntercept(existingBslText, method.name, kind);
		return {
			label: `&${meta.annotationRu}("${method.name}")`,
			description: existing ? `уже существует (${existing.name}) — перейти` : undefined,
			detail: meta.detail,
			interceptKind: kind,
		};
	});

	const picked = await vscode.window.showQuickPick(items, {
		placeHolder: `Выберите способ перехвата метода «${method.name}»`,
		matchOnDetail: true,
	});
	return picked?.interceptKind;
}

function findBodyCursorOffsetInSnippet(snippetCode: string, kind: CfeInterceptKind): { lineOffset: number; character: number } {
	const lines = snippetCode.split('\n');
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i];
		if (kind === 'ChangeAndValidate' && line.trim() === '#Вставка') {
			const nextLineIdx = i + 1 < lines.length ? i + 1 : i;
			return { lineOffset: nextLineIdx, character: lines[nextLineIdx].length };
		}
		if (
			(kind === 'Before' || kind === 'After') &&
			line.includes('TODO:')
		) {
			return { lineOffset: i, character: line.length };
		}
		if (kind === 'Around' && line.includes('ПродолжитьВызов(')) {
			return { lineOffset: i, character: line.length };
		}
	}
	return { lineOffset: 0, character: 0 };
}

async function appendSnippetAndFocus(
	bslFilePath: string,
	snippetCode: string,
	kind: CfeInterceptKind
): Promise<void> {
	const uri = vscode.Uri.file(bslFilePath);
	const doc = await vscode.workspace.openTextDocument(uri);
	const existingText = doc.getText();
	const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
	const normalizedSnippet = snippetCode.replace(/\r?\n/g, eol);

	let prefix = '';
	if (existingText.trim().length > 0) {
		if (existingText.endsWith('\n\n') || existingText.endsWith('\r\n\r\n')) {
			prefix = '';
		} else if (existingText.endsWith('\n')) {
			prefix = eol;
		} else {
			prefix = `${eol}${eol}`;
		}
	}

	const insertText = `${prefix}${normalizedSnippet}${eol}`;
	const lastLine = Math.max(0, doc.lineCount - 1);
	const endPos = doc.lineAt(lastLine).range.end;

	const edit = new vscode.WorkspaceEdit();
	edit.insert(uri, endPos, insertText);
	const applied = await vscode.workspace.applyEdit(edit);
	if (!applied) {
		throw new Error(`Не удалось вставить перехватчик в ${bslFilePath}`);
	}
	await doc.save();

	const snippetStartOffset = doc.offsetAt(endPos) + prefix.length;
	const snippetStartPos = doc.positionAt(snippetStartOffset);
	const bodyPos = findBodyCursorOffsetInSnippet(snippetCode, kind);
	const targetLine = Math.min(doc.lineCount - 1, snippetStartPos.line + bodyPos.lineOffset);
	const targetPos = new vscode.Position(targetLine, bodyPos.character);

	const editor = await vscode.window.showTextDocument(doc, { preview: false });
	editor.selection = new vscode.Selection(targetPos, targetPos);
	editor.revealRange(
		new vscode.Range(snippetStartPos, targetPos),
		vscode.TextEditorRevealType.InCenterIfOutsideViewport
	);
}

async function openMethodAtLine(bslFilePath: string, method: BslParsedMethod): Promise<void> {
	const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(bslFilePath));
	const editor = await vscode.window.showTextDocument(doc, { preview: false });
	const lineIdx = Math.min(
		doc.lineCount - 1,
		method.headerEndLine + 1 <= method.endLine ? method.headerEndLine + 1 : method.startLine
	);
	const pos = new vscode.Position(lineIdx, doc.lineAt(lineIdx).text.length);
	editor.selection = new vscode.Selection(pos, pos);
	editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

async function tryReadExtensionInfoFromSrcRoot(srcRoot: string): Promise<EdtExtensionInfo | undefined> {
	const mdoPath = path.join(srcRoot, 'Configuration', 'Configuration.mdo');
	try {
		const text = await fs.readFile(mdoPath, 'utf8');
		return parseExtensionConfigurationMdo(text, mdoPath);
	} catch {
		return undefined;
	}
}

async function handleInterceptFromExtensionModule(
	editor: vscode.TextEditor,
	location: CfeObjectLocation,
	currentExtension: EdtExtensionInfo
): Promise<void> {
	const searchRoots = getWorkspaceSearchRoots();
	let baseConfigs = await discoverBaseConfigurations(searchRoots);
	if (baseConfigs.length === 0) {
		const parentDir = path.dirname(path.dirname(currentExtension.srcRoot));
		baseConfigs = await discoverBaseConfigurations([parentDir]);
	}
	if (baseConfigs.length === 0) {
		void vscode.window.showErrorMessage(
			'Не найдена основная конфигурация 1C:EDT в рабочей области для выбора перехватываемого метода.'
		);
		return;
	}

	let baseConfig: EdtConfigurationRoot | undefined;
	if (baseConfigs.length === 1) {
		baseConfig = baseConfigs[0];
	} else {
		const picked = await vscode.window.showQuickPick(
			baseConfigs.map((cfg) => ({
				label: cfg.name,
				detail: path.dirname(cfg.srcRoot),
				cfg,
			})),
			{ placeHolder: 'Выберите основную конфигурацию 1C:EDT' }
		);
		baseConfig = picked?.cfg;
	}
	if (!baseConfig) {
		return;
	}

	const relModulePath = path.relative(location.srcRoot, editor.document.uri.fsPath);
	const sourceModulePath = path.join(baseConfig.srcRoot, relModulePath);
	let sourceText: string;
	try {
		sourceText = await fs.readFile(sourceModulePath, 'utf8');
	} catch {
		void vscode.window.showErrorMessage(
			`Исходный модуль основной конфигурации не найден: ${sourceModulePath}`
		);
		return;
	}

	const sourceMethods = parseBslMethods(sourceText);
	if (sourceMethods.length === 0) {
		void vscode.window.showInformationMessage('В исходном модуле основной конфигурации не найдено методов.');
		return;
	}

	const method = await pickMethodFromList(
		sourceMethods,
		`Выберите метод из «${path.basename(sourceModulePath)}» для перехвата`
	);
	if (!method) {
		return;
	}

	const currentText = editor.document.getText();
	const kind = await pickInterceptKind(method, currentText);
	if (!kind) {
		return;
	}

	const existing = findExistingIntercept(currentText, method.name, kind);
	if (existing) {
		await openMethodAtLine(editor.document.uri.fsPath, existing);
		void vscode.window.showInformationMessage(
			`Перехватчик «${existing.name}» уже существует в этом модуле.`
		);
		return;
	}

	const snippet = buildMethodInterceptSnippet(method, {
		kind,
		namePrefix: currentExtension.namePrefix,
		existingExtensionBslText: currentText,
	});
	await appendSnippetAndFocus(editor.document.uri.fsPath, snippet.code, kind);
	void vscode.window.showInformationMessage(
		`Добавлен перехватчик «${snippet.generatedMethodName}» (&${INTERCEPT_LABELS[kind].annotationRu}).`
	);
}

async function handleInterceptFromBaseModule(
	editor: vscode.TextEditor,
	location: CfeObjectLocation
): Promise<void> {
	const extensions = await discoverExtensionsWithFallback(editor.document.uri.fsPath);
	if (extensions.length === 0) {
		void vscode.window.showErrorMessage(
			'В рабочей области не найдено ни одного CFE-расширения 1C:EDT.'
		);
		return;
	}

	const extension = await pickExtension(
		extensions,
		'Выберите CFE-расширение 1C:EDT для добавления перехватчика'
	);
	if (!extension) {
		return;
	}

	const methods = parseBslMethods(editor.document.getText());
	if (methods.length === 0) {
		void vscode.window.showInformationMessage('В текущем модуле BSL не найдено ни одного метода.');
		return;
	}

	let method = findMethodAtLine(methods, editor.selection.active.line);
	if (!method) {
		method = await pickMethodFromList(methods, 'Выберите метод BSL для перехвата в расширении');
	}
	if (!method) {
		return;
	}

	const relModulePath = path.relative(location.srcRoot, editor.document.uri.fsPath);
	const targetBslPath = path.join(extension.srcRoot, relModulePath);
	let existingExtBsl = '';
	try {
		existingExtBsl = await fs.readFile(targetBslPath, 'utf8');
	} catch {
		existingExtBsl = '';
	}

	const kind = await pickInterceptKind(method, existingExtBsl);
	if (!kind) {
		return;
	}

	const existing = findExistingIntercept(existingExtBsl, method.name, kind);
	if (existing) {
		await openMethodAtLine(targetBslPath, existing);
		void vscode.window.showInformationMessage(
			`Перехватчик «${existing.name}» уже существует в расширении «${extension.name}».`
		);
		return;
	}

	const modulesToExtend: CfeModuleFileKind[] = location.moduleKind ? [location.moduleKind] : [];
	await adoptObjectToEdtExtension({
		sourceObjectMdoPath: location.objectMdoPath,
		objectKind: location.objectKind,
		objectName: location.objectName,
		extension,
		modulesToExtend,
		formName: location.formName,
	});

	let currentTargetText = '';
	try {
		const openDoc = vscode.workspace.textDocuments.find(
			(d) => path.resolve(d.uri.fsPath).toLowerCase() === path.resolve(targetBslPath).toLowerCase()
		);
		currentTargetText = openDoc ? openDoc.getText() : await fs.readFile(targetBslPath, 'utf8');
	} catch {
		currentTargetText = '';
	}

	const snippet = buildMethodInterceptSnippet(method, {
		kind,
		namePrefix: extension.namePrefix,
		existingExtensionBslText: currentTargetText,
	});
	await appendSnippetAndFocus(targetBslPath, snippet.code, kind);
	void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
	void vscode.window.showInformationMessage(
		`Перехватчик «${snippet.generatedMethodName}» добавлен в расширение «${extension.name}».`
	);
}

async function interceptMethodCommand(): Promise<void> {
	const editor = vscode.window.activeTextEditor;
	if (!editor) {
		void vscode.window.showInformationMessage('Откройте модуль `.bsl` для перехвата метода в расширении.');
		return;
	}
	const bslPath = editor.document.uri.fsPath;
	if (!bslPath.toLowerCase().endsWith('.bsl')) {
		void vscode.window.showInformationMessage('Команда доступна только для файлов модулей `.bsl`.');
		return;
	}

	const location = resolveBslLocationInEdt(bslPath);
	if (!location) {
		void vscode.window.showErrorMessage(
			'Не удалось определить объект метаданных 1C:EDT по пути к файлу `.bsl`.'
		);
		return;
	}

	const currentExtension = await tryReadExtensionInfoFromSrcRoot(location.srcRoot);
	if (currentExtension) {
		await handleInterceptFromExtensionModule(editor, location, currentExtension);
		return;
	}

	await handleInterceptFromBaseModule(editor, location);
}

interface ResolvedMdoTarget {
	readonly mdoPath: string;
	readonly objectKind: string;
	readonly objectName: string;
}

function resolveMdoTargetFromArg(item: unknown): ResolvedMdoTarget | undefined {
	let mdoPath: string | undefined;
	let objectKind: string | undefined;
	let objectName: string | undefined;

	if (typeof item === 'string') {
		mdoPath = item;
	} else if (item instanceof vscode.Uri) {
		mdoPath = item.fsPath;
	} else if (item instanceof MetadataLeafTreeItem) {
		mdoPath = item.resourceUri?.fsPath;
		objectKind = item.objectType;
		objectName = item.name;
	} else if (item && typeof item === 'object') {
		const candidate = item as { resourceUri?: vscode.Uri; fsPath?: string; objectType?: string; name?: string };
		mdoPath = candidate.resourceUri?.fsPath ?? candidate.fsPath;
		objectKind = candidate.objectType;
		objectName = candidate.name;
	}

	if (!mdoPath || !mdoPath.toLowerCase().endsWith('.mdo')) {
		return undefined;
	}

	const resolved = path.resolve(mdoPath);
	if (!objectName) {
		objectName = path.basename(resolved, '.mdo');
	}
	if (!objectKind) {
		const collectionDir = path.basename(path.dirname(path.dirname(resolved)));
		objectKind = COLLECTION_DIR_TO_OBJECT_KIND[collectionDir];
	}
	if (!objectKind) {
		return undefined;
	}

	return {
		mdoPath: resolved,
		objectKind,
		objectName,
	};
}

async function adoptObjectWithModulesCommand(item?: unknown): Promise<void> {
	let target = resolveMdoTargetFromArg(item);
	if (!target) {
		const activePath = vscode.window.activeTextEditor?.document.uri.fsPath;
		if (activePath?.toLowerCase().endsWith('.mdo')) {
			target = resolveMdoTargetFromArg(activePath);
		} else if (activePath?.toLowerCase().endsWith('.bsl')) {
			const loc = resolveBslLocationInEdt(activePath);
			if (loc && loc.objectKind !== 'Configuration') {
				target = {
					mdoPath: loc.objectMdoPath,
					objectKind: loc.objectKind,
					objectName: loc.objectName,
				};
			}
		}
	}

	if (!target) {
		void vscode.window.showInformationMessage(
			'Выберите объект метаданных 1C:EDT (`.mdo`) в дереве метаданных.'
		);
		return;
	}

	const allExtensions = await discoverExtensionsWithFallback(target.mdoPath);
	const targetNorm = target.mdoPath.toLowerCase();
	const extensions = allExtensions.filter(
		(ext) => !targetNorm.startsWith(`${path.resolve(ext.srcRoot).toLowerCase()}${path.sep}`)
	);

	if (extensions.length === 0) {
		void vscode.window.showErrorMessage(
			'В рабочей области не найдено подходящих CFE-расширений 1C:EDT.'
		);
		return;
	}

	const extension = await pickExtension(
		extensions,
		`Выберите CFE-расширение для заимствования «${target.objectKind}.${target.objectName}»`
	);
	if (!extension) {
		return;
	}

	const availableModules = getAvailableModulesForObjectKind(target.objectKind);
	let modulesToExtend: readonly CfeModuleFileKind[] = availableModules;

	if (availableModules.length > 1 && !DIRECT_ADOPT_SINGLE_MODULE_KINDS.has(target.objectKind)) {
		const picked = await vscode.window.showQuickPick(
			availableModules.map((modKind) => ({
				label: MODULE_KIND_TITLES[modKind],
				description: `${modKind}.bsl`,
				picked: true,
				modKind,
			})),
			{
				canPickMany: true,
				placeHolder: `Выберите модули для заимствования «${target.objectKind}.${target.objectName}»`,
			}
		);
		if (!picked) {
			return;
		}
		modulesToExtend = picked.map((entry) => entry.modKind);
	}

	const result = await adoptObjectToEdtExtension({
		sourceObjectMdoPath: target.mdoPath,
		objectKind: target.objectKind,
		objectName: target.objectName,
		extension,
		modulesToExtend,
	});

	void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
	const statusParts: string[] = [];
	statusParts.push(result.createdMdo ? 'создан .mdo' : 'обновлён .mdo');
	if (result.createdModules.length > 0) {
		statusParts.push(`создано модулей: ${result.createdModules.length}`);
	}
	if (result.updatedConfigurationMdo) {
		statusParts.push('добавлен в Configuration.mdo');
	}
	void vscode.window.showInformationMessage(
		`Объект «${target.objectKind}.${target.objectName}» заимствован в «${extension.name}» (${statusParts.join(', ')}).`
	);
}

/**
 * Регистрирует команды CFE-заимствования объектов и генерации перехватчиков BSL.
 */
export function registerCfeAdoptCommands(
	_context: vscode.ExtensionContext
): vscode.Disposable[] {
	return [
		vscode.commands.registerCommand('1c-agy-tools.cfe.interceptMethod', async () => {
			try {
				await interceptMethodCommand();
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				void vscode.window.showErrorMessage(`Ошибка перехвата метода в CFE: ${message}`);
			}
		}),
		vscode.commands.registerCommand(
			'1c-agy-tools.cfe.adoptObjectWithModules',
			async (item?: unknown) => {
				try {
					await adoptObjectWithModulesCommand(item);
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					void vscode.window.showErrorMessage(`Ошибка заимствования объекта в CFE: ${message}`);
				}
			}
		),
	];
}
