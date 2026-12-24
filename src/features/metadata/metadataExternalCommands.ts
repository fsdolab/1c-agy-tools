/**
 * Clean-room команды внешних артефактов, инициализации проектов 1C:EDT/CFE, БСП и компонент (`0 sync_fs`).
 *
 * @module metadataExternalCommands
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	describeComponentState,
	readComponentStates,
	showComponentError,
} from '../../shared/runtime/componentDownloader';
import { notifyQuiet } from '../../shared/runtime/structuredLogger';
import { currentRoot } from '../../shared/workspace/activeProjectState';
import {
	CONVENTIONAL_PATHS,
	invalidateProjectLayout,
	projectPaths,
	readEdtProjectMetadata,
	resolveProjectLayout,
	sameOrUnder,
	type SourceFormat,
} from '../../shared/workspace/layoutScanner';
import { formatOfFile, moduleFileOf } from '../../shared/workspace/metadataPaths';
import { createEdtProject, pickEdtPlatform, validateEdtProject } from '../edt/edtFeatureCommands';
import { edtProjectName, ensureProjectRegistered } from '../edt/edtCliEngine';
import { TaskOutputChain } from '../tasks/platformTask';
import { addEdtExternalArtifact, initEmptyEdtCfe } from './edtMdoMutator';
import { readEdtConfigurationProperties } from './edtMdoParser';
import { edtProjectDirOf, sourceDirectoryOf } from './metadataObjectCommands';
import {
	CLI_ERR_PREVIEW,
	EDT_ONLY_MESSAGE,
	isDirectoryAsync,
	pathExistsAsync,
	resolveSelectedMetadataLeaf,
	resolveSelectedMetadataSource,
	type MetadataCommandDeps,
} from './metadataNavigationCommands';
import { MetadataLeafTreeItem, MetadataSourceTreeItem } from './metadataNavigatorController';
import { resolveMetadataSolutionRoot } from './metadataSolutionRoot';
import {
	BSP_REGISTRATION_MARKER,
	buildBspRegistration,
	escapeEdtXmlText,
} from './metadataTemplateGenerators';
import { loadProjectMetadataTree } from './metadataCatalogTree';

/**
 * Вычисляет каталог проекта нового расширения рядом с проектом конфигурации
 * или внутри каталога расширений Scheme B (`cfe/`).
 */
export async function extensionProjectDir(
	configurationMdo: string,
	name: string,
	workspaceRoot?: string,
	extensionsContainer?: string
): Promise<string> {
	const projectDir = path.dirname(path.dirname(path.dirname(configurationMdo)));
	const extFolderName = `${await edtProjectName(projectDir)}.${name}`;
	if (workspaceRoot && path.dirname(projectDir) !== workspaceRoot) {
		const candidates = [
			...(extensionsContainer ? [path.resolve(workspaceRoot, extensionsContainer)] : []),
			path.join(workspaceRoot, 'cfe'),
			path.join(workspaceRoot, CONVENTIONAL_PATHS.cfe),
		];
		for (const candidate of candidates) {
			if (await isDirectoryAsync(candidate)) {
				return path.join(candidate, extFolderName);
			}
		}
	}
	return path.join(path.dirname(projectDir), extFolderName);
}

/** Регистрирует проект расширения в рабочей области 1С:EDT (`.metadata`) с возможностью повтора. */
async function registerEdtExtensionInWorkspace(
	cfeRoot: string,
	root: string,
	name: string,
	created = false
): Promise<void> {
	const reg = await vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: `Подключение расширения «${name}» к рабочей области 1С:EDT...`,
		},
		() => ensureProjectRegistered(cfeRoot, root, root, new TaskOutputChain(true))
	);
	if (reg.exitCode === 0) {
		notifyQuiet(
			created
				? `Расширение ${name} создано и подключено к рабочей области 1С:EDT`
				: `Расширение «${name}» подключено к рабочей области 1С:EDT`
		);
		return;
	}
	const prefix = created
		? `Расширение «${name}» создано в ${cfeRoot}, но не подключено к рабочей области 1С:EDT`
		: `Не удалось подключить расширение «${name}» к рабочей области 1С:EDT`;
	const action = await vscode.window.showWarningMessage(
		`${prefix} (${reg.error ?? 'импортируйте проект в EDT вручную'}).`,
		'Повторить подключение'
	);
	if (action === 'Повторить подключение') {
		await registerEdtExtensionInWorkspace(cfeRoot, root, name, created);
	}
}

/** Создаёт новый внешний отчёт или внешнюю обработку формата 1C:EDT (v0.9.92). */
export async function addExternalArtifact(
	deps: MetadataCommandDeps,
	sourceKind: 'externalErf' | 'externalEpf'
): Promise<void> {
	const workspaceRoot = currentRoot();
	if (!workspaceRoot) {
		void vscode.window.showInformationMessage('Откройте папку проекта.');
		return;
	}
	const isReport = sourceKind === 'externalErf';
	const solutionRoot = await resolveMetadataSolutionRoot(workspaceRoot);
	const paths = await projectPaths(solutionRoot);
	const rootRelative = isReport
		? (paths.reportsContainer ?? CONVENTIONAL_PATHS.erf)
		: (paths.processorsContainer ?? CONVENTIONAL_PATHS.epf);
	const layout = await resolveProjectLayout(solutionRoot);
	const configuration = layout.configuration;
	if (configuration?.format === 'designer') {
		void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
		return;
	}
	const target = externalArtifactTarget(solutionRoot, rootRelative, 'edt', configuration);
	if (target.configurationMdo !== undefined && !(await pathExistsAsync(target.configurationMdo))) {
		void vscode.window.showErrorMessage('Не найдена конфигурация.');
		return;
	}
	let runtimeVersion: string | undefined;
	if (target.configurationMdo === undefined) {
		const platform = await pickEdtPlatform();
		if (!platform) {
			return;
		}
		runtimeVersion = platform.platform;
	} else if (configuration?.dir) {
		try {
			const baseMeta = await readEdtProjectMetadata(configuration.dir);
			if (baseMeta?.runtimeVersion?.trim()) {
				runtimeVersion = baseMeta.runtimeVersion.trim();
			}
		} catch {
			// используется версия по умолчанию ниже
		}
	}
	try {
		await fs.mkdir(target.artifactsRoot, { recursive: true });
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		void vscode.window.showErrorMessage(msg.slice(0, CLI_ERR_PREVIEW));
		return;
	}

	let existingNames: string[] = [];
	try {
		const entries = await fs.readdir(target.artifactsRoot, { withFileTypes: true });
		existingNames = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
	} catch {
		existingNames = [];
	}

	const existingLower = new Set(existingNames.map((n) => n.toLowerCase()));
	const prefix = isReport ? 'ВнешнийОтчет' : 'ВнешняяОбработка';
	let nextIndex = 1;
	while (existingLower.has(`${prefix}${nextIndex}`.toLowerCase())) {
		nextIndex += 1;
	}
	const defaultName = `${prefix}${nextIndex}`;
	const rawName = await vscode.window.showInputBox({
		title: isReport ? 'Новый внешний отчёт' : 'Новая внешняя обработка',
		prompt: `Имя объекта (проект 1C:EDT в ${target.artifactsRoot})`,
		value: defaultName,
		ignoreFocusOut: true,
		validateInput: (val) => {
			const trimmed = val.trim();
			if (!trimmed) {
				return 'Укажите имя объекта';
			}
			if (!/^[А-Яа-яЁёA-Za-z_][А-Яа-яЁёA-Za-z0-9_]*$/.test(trimmed)) {
				return 'Допустимы буквы, цифры и подчёркивание; имя должно начинаться с буквы или подчёркивания';
			}
			if (existingLower.has(trimmed.toLowerCase())) {
				return `Каталог или объект «${trimmed}» уже существует`;
			}
			return undefined;
		},
	});
	if (rawName === undefined) {
		return;
	}
	const candidate = rawName.trim();
	try {
		const projDir = path.join(target.artifactsRoot, candidate);
		const srcDir = path.join(projDir, 'src');
		const dtInfDir = path.join(projDir, 'DT-INF');
		await fs.mkdir(dtInfDir, { recursive: true });
		const platformVer = runtimeVersion ?? '8.3.27';
		await fs.writeFile(
			path.join(dtInfDir, 'PROJECT.PMF'),
			`Manifest-Version: 1.0\nRuntime-Version: ${platformVer}\n`,
			'utf8'
		);
		await fs.writeFile(
			path.join(projDir, '.project'),
			[
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<projectDescription>',
				`  <name>${escapeEdtXmlText(candidate)}</name>`,
				'  <comment></comment>',
				'  <projects></projects>',
				'  <buildSpec>',
				'    <buildCommand>',
				'      <name>org.eclipse.xtext.ui.shared.xtextBuilder</name>',
				'      <arguments></arguments>',
				'    </buildCommand>',
				'  </buildSpec>',
				'  <natures>',
				'    <nature>org.eclipse.xtext.ui.shared.xtextNature</nature>',
				'    <nature>com._1c.g5.v8.dt.core.V8ExternalObjectNature</nature>',
				'  </natures>',
				'</projectDescription>',
				'',
			].join('\n'),
			'utf8'
		);
		if (target.configurationMdo) {
			const baseCfg = readEdtConfigurationProperties(target.configurationMdo);
			const metaInfDir = path.join(projDir, 'META-INF');
			await fs.mkdir(metaInfDir, { recursive: true });
			await fs.writeFile(
				path.join(metaInfDir, 'MANIFEST.MF'),
				`Manifest-Version: 1.0\nBundle-ManifestVersion: 2\nBase-Project: ${baseCfg.name}\n`,
				'utf8'
			);
		}
		addEdtExternalArtifact(
			srcDir,
			isReport ? 'ExternalReport' : 'ExternalDataProcessor',
			candidate
		);
	} catch (e) {
		void vscode.window.showErrorMessage(
			(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
		);
		return;
	}
	invalidateProjectLayout(workspaceRoot);
	if (path.resolve(solutionRoot) !== path.resolve(workspaceRoot)) {
		invalidateProjectLayout(solutionRoot);
	}
	await deps.metadataTreeProvider.refresh({ forceRevalidate: true });
	notifyQuiet(
		isReport
			? `Внешний отчёт «${candidate}» добавлен.`
			: `Внешняя обработка «${candidate}» добавлена.`
	);
}

/** Регистрирует команды внешних объектов, CFE-инициализации, EDT-валидации, БСП и компонент. */
export function registerMetadataExternalCommands(deps: MetadataCommandDeps): vscode.Disposable[] {
	const {
		context,
		metadataTreeProvider,
		registerMetadataCommand,
		runMetadataMutation,
		getActiveMetadataSelection,
	} = deps;

	return [
		registerMetadataCommand('1c-agy-tools.metadata.addExternalReport', () => {
			void runMetadataMutation(() => addExternalArtifact(deps, 'externalErf'));
		}),
		registerMetadataCommand('1c-agy-tools.metadata.addExternalProcessor', () => {
			void runMetadataMutation(() => addExternalArtifact(deps, 'externalEpf'));
		}),
		registerMetadataCommand('1c-agy-tools.metadata.initEmptyCfe', async () => {
			await runMetadataMutation(async () => {
				const root = currentRoot();
				if (!root) {
					void vscode.window.showInformationMessage('Нет открытой папки проекта.');
					return;
				}
				const configurationXml = metadataTreeProvider.configurationXml;
				if (!configurationXml || !(await pathExistsAsync(configurationXml))) {
					void vscode.window.showInformationMessage(
						'Не найдена конфигурация 1C:EDT (Configuration.mdo): режимы совместимости расширения берутся из неё.'
					);
					return;
				}
				if (formatOfFile(configurationXml) !== 'edt') {
					void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
					return;
				}

				const name = await vscode.window.showInputBox({
					title: 'Новое расширение',
					prompt: 'Имя расширения',
					validateInput: (value) => (value.trim() === '' ? 'Имя обязательно' : undefined),
				});
				if (!name) {
					return;
				}
				const namePrefix = await vscode.window.showInputBox({
					title: 'Новое расширение',
					prompt: 'Префикс имён объектов; можно оставить пустым',
					value: '',
				});
				if (namePrefix === undefined) {
					return;
				}
				const purposeItem = await vscode.window.showQuickPick(
					[
						{ label: 'Дополнение', description: 'add-on', value: 'add-on' },
						{ label: 'Адаптация', description: 'customization', value: 'customization' },
						{ label: 'Исправление', description: 'patch', value: 'patch' },
					],
					{ title: 'Назначение расширения' }
				);
				if (!purposeItem) {
					return;
				}

				const paths = await projectPaths(root);
				const cfeRoot = await extensionProjectDir(
					configurationXml,
					name.trim(),
					root,
					paths.extensionsContainer
				);
				if (!sameOrUnder(cfeRoot, root)) {
					void vscode.window.showErrorMessage(
						'Проект расширения создаётся рядом с проектом конфигурации, а открыта папка самого проекта. Откройте рабочую область 1С:EDT с проектами.'
					);
					return;
				}
				if (await pathExistsAsync(cfeRoot)) {
					void vscode.window.showErrorMessage(`Каталог расширения уже есть: ${cfeRoot}`);
					return;
				}
				try {
					const mainCfg = readEdtConfigurationProperties(configurationXml);
					const edtPurpose: 'AddOn' | 'Patch' | 'Customization' =
						purposeItem.value === 'add-on'
							? 'AddOn'
							: purposeItem.value === 'patch'
								? 'Patch'
								: 'Customization';
					initEmptyEdtCfe(cfeRoot, {
						name: name.trim(),
						namePrefix: namePrefix.trim(),
						purpose: edtPurpose,
						compatibilityMode: mainCfg.compatibilityMode || 'Version8_3_24',
						languageCode: mainCfg.languageCode || 'ru',
					});
					invalidateProjectLayout(root);
					await metadataTreeProvider.refresh();
					if (await pathExistsAsync(path.join(root, '.metadata'))) {
						await registerEdtExtensionInWorkspace(cfeRoot, root, name.trim(), true);
					} else {
						notifyQuiet(`Расширение ${name.trim()} создано`);
					}
				} catch (e) {
					const msg = e instanceof Error ? e.message : String(e);
					void vscode.window.showErrorMessage(msg.slice(0, CLI_ERR_PREVIEW));
				}
			});
		}),
		registerMetadataCommand('1c-agy-tools.metadata.registerEdtProject', async (item?: vscode.TreeItem) => {
			const selected = item instanceof MetadataSourceTreeItem ? item : getActiveMetadataSelection();
			const source = selected instanceof MetadataSourceTreeItem ? selected : undefined;
			if (!source || source.sourceKind !== 'extension') {
				void vscode.window.showInformationMessage('Выберите расширение в дереве.');
				return;
			}
			const root = currentRoot();
			const dir = sourceDirectoryOf(source);
			if (!root || !dir || !(await pathExistsAsync(path.join(dir, '.project')))) {
				void vscode.window.showInformationMessage(
					'Команда доступна только для проектов 1С:EDT (с файлом .project).'
				);
				return;
			}
			if (!(await pathExistsAsync(path.join(root, '.metadata')))) {
				void vscode.window.showInformationMessage(
					'В корне открытой папки не найдена рабочая область 1С:EDT (.metadata).'
				);
				return;
			}
			const name = typeof source.label === 'string' ? source.label : source.sourceId;
			await registerEdtExtensionInWorkspace(dir, root, name, false);
		}),
		registerMetadataCommand(
			'1c-agy-tools.metadata.validateDump',
			async (item?: MetadataSourceTreeItem) => {
				const source = resolveSelectedMetadataSource(deps, item);
				const descriptor = source?.configurationXmlAbs ?? metadataTreeProvider.configurationXml;
				if (!descriptor || formatOfFile(descriptor) !== 'edt') {
					void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
					return;
				}
				await validateEdtProject(edtProjectDirOf(descriptor));
			}
		),
		registerMetadataCommand('1c-agy-tools.metadata.initEmptyCf', async () => {
			await runMetadataMutation(async () => {
				if (await createEdtProject(context)) {
					await metadataTreeProvider.refresh();
				}
			});
		}),
		registerMetadataCommand('1c-agy-tools.metadata.getProjectTree', async () => {
			const root = currentRoot();
			const cached = metadataTreeProvider.cachedTreeOf(root);
			if (cached) {
				return cached;
			}
			if (!root) {
				return undefined;
			}
			return loadProjectMetadataTree(context, root);
		}),
		registerMetadataCommand('1c-agy-tools.epf.addBspRegistration', async (item?: MetadataLeafTreeItem) => {
			const node = resolveSelectedMetadataLeaf(
				deps,
				item instanceof MetadataLeafTreeItem ? item : undefined
			);
			if (!node?.resourceUri) {
				void vscode.window.showInformationMessage('Выберите внешний отчёт или обработку.');
				return;
			}
			const report = node.objectType === 'ExternalReport';
			const modulePath = moduleFileOf(node.resourceUri.fsPath, 'object');
			let existing = '';
			try {
				existing = new TextDecoder('utf-8').decode(
					await vscode.workspace.fs.readFile(vscode.Uri.file(modulePath))
				);
			} catch {
				existing = '';
			}
			if (existing.includes(BSP_REGISTRATION_MARKER)) {
				void vscode.window.showInformationMessage('Регистрация БСП уже есть в объектном модуле.');
				return;
			}
			const presentation = await vscode.window.showInputBox({
				title: 'Представление команды',
				value: node.name,
				validateInput: (value) => (!value.trim() ? 'Введите представление.' : null),
			});
			if (!presentation) {
				return;
			}
			const block = buildBspRegistration({
				report,
				presentation: presentation.trim().replaceAll("'", '"'),
				commandId: report ? 'ОткрытьФорму' : 'ВыполнитьОбработку',
			});
			const bom = '\uFEFF';
			const next =
				existing.length === 0
					? bom + block
					: existing + (existing.endsWith('\n') ? '' : '\r\n') + '\r\n' + block;
			await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(modulePath)));
			await vscode.workspace.fs.writeFile(vscode.Uri.file(modulePath), new TextEncoder().encode(next));
			const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(modulePath));
			await vscode.window.showTextDocument(doc, { preview: false });
			notifyQuiet('Регистрация БСП добавлена');
		}),
		registerMetadataCommand('1c-agy-tools.components.update', async () => {
			const states = await readComponentStates(context);
			const picked = await vscode.window.showQuickPick(
				states.map((state) => ({
					label: state.spec.title,
					description: describeComponentState(state),
					state,
					picked: true,
				})),
				{
					title: 'Обновить внешние компоненты',
					canPickMany: true,
					placeHolder: 'Выбранное будет загружено заново сразу, даже если задан свой путь',
				}
			);
			if (!picked || picked.length === 0) {
				return;
			}

			const done: string[] = [];
			await vscode.window.withProgress(
				{ location: vscode.ProgressLocation.Notification, title: 'Обновление внешних компонентов' },
				async (progress) => {
					for (const item of picked) {
						progress.report({ message: item.state.spec.title });
						try {
							await item.state.spec.clear(context);
							await item.state.spec.download(context);
							const version = await item.state.spec.version(context).catch(() => undefined);
							done.push(version ? `${item.state.spec.title} ${version}` : item.state.spec.title);
						} catch (error) {
							await showComponentError(
								`${item.state.spec.title}: ${error instanceof Error ? error.message : String(error)}`
							);
						}
					}
				}
			);

			if (done.length > 0) {
				notifyQuiet(`Обновлены компоненты: ${done.join(', ')}`);
			}
		}),
	];
}

export interface ExternalArtifactTarget {
	readonly artifactsRoot: string;
	readonly configurationMdo?: string;
}

/** Вычисляет целевой каталог для новой внешней обработки/отчёта и (для EDT) путь к `Configuration.mdo`. */
export function externalArtifactTarget(
	workspaceRoot: string,
	containerRelative: string,
	format: SourceFormat,
	configuration: { dir: string; format: SourceFormat } | undefined
): ExternalArtifactTarget {
	if (format === 'designer') {
		return { artifactsRoot: path.resolve(workspaceRoot, containerRelative) };
	}

	const edtConfigDir = configuration?.format === 'edt' ? configuration.dir : undefined;
	const parentDir = edtConfigDir ? path.dirname(edtConfigDir) : undefined;
	const artifactsRoot = parentDir && sameOrUnder(parentDir, workspaceRoot) ? parentDir : workspaceRoot;

	return edtConfigDir
		? {
				artifactsRoot,
				configurationMdo: path.join(edtConfigDir, 'src', 'Configuration', 'Configuration.mdo'),
			}
		: { artifactsRoot };
}
