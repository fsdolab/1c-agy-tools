/**
 * Загрузка глобальных команд конфигурации (Независимые и Параметризуемые) из EDT `.mdo`
 * для подвкладки «Глобальные команды» редактора формы (Clean-Room по Скрину 6 EDT).
 * @module edtFormCommandsCatalog
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface EdtGlobalCommandItem {
	/** Полная ссылка команды: `CommonCommand.Имя` или `Document.Заказ.Command.Имя`. */
	readonly id: string;
	readonly name: string;
	readonly title: string;
	readonly group: string;
	readonly representation: string;
	readonly toolTip: string;
	readonly parameterTypes: readonly string[];
	readonly ownerLabel?: string;
}

export interface EdtSubsystemCommandsGroup {
	readonly name: string;
	readonly title: string;
	readonly commands: readonly EdtGlobalCommandItem[];
}

export interface EdtGlobalCommandsCatalog {
	/** Независимые команды: по подсистемам (и группа «Прочие общие команды»). */
	readonly independentSubsystems: readonly EdtSubsystemCommandsGroup[];
	/** Параметризуемые команды, подходящие под типы основного реквизита (`Объект`). */
	readonly parameterizedObject: readonly EdtGlobalCommandItem[];
	/** Параметризуемые команды, подходящие под типы реквизитов элементов (`Элементы`). */
	readonly parameterizedItems: readonly EdtGlobalCommandItem[];
}

const OBJECT_FOLDER_TO_MD_TYPE: ReadonlyArray<readonly [string, string, string]> = [
	['Catalogs', 'Catalog', 'CatalogRef'],
	['Documents', 'Document', 'DocumentRef'],
	['DataProcessors', 'DataProcessor', 'DataProcessorObject'],
	['Reports', 'Report', 'ReportObject'],
	['BusinessProcesses', 'BusinessProcess', 'BusinessProcessRef'],
	['Tasks', 'Task', 'TaskRef'],
	['ChartsOfCharacteristicTypes', 'ChartOfCharacteristicTypes', 'ChartOfCharacteristicTypesRef'],
	['ChartsOfAccounts', 'ChartOfAccounts', 'ChartOfAccountsRef'],
	['ChartsOfCalculationTypes', 'ChartOfCalculationTypes', 'ChartOfCalculationTypesRef'],
	['ExchangePlans', 'ExchangePlan', 'ExchangePlanRef'],
	['InformationRegisters', 'InformationRegister', 'InformationRegisterRecordSet'],
	['AccumulationRegisters', 'AccumulationRegister', 'AccumulationRegisterRecordSet'],
];

function extractTag(block: string, tag: string): string {
	return new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(block)?.[1]?.trim() ?? '';
}

function extractRuValue(block: string, tag: 'synonym' | 'toolTip'): string {
	return new RegExp(`<${tag}>[\\s\\S]*?<value>([^<]*)</value>[\\s\\S]*?</${tag}>`).exec(block)?.[1]?.trim() ?? '';
}

function extractCommandParameterTypes(block: string): string[] {
	const paramBlock = /<commandParameterType>([\s\S]*?)<\/commandParameterType>/.exec(block)?.[1];
	if (!paramBlock) {
		return [];
	}
	return [...paramBlock.matchAll(/<types>([^<]+)<\/types>/g)]
		.map((m) => m[1].trim().replace(/^cfg:/, ''))
		.filter(Boolean);
}

/**
 * Загружает независимые (по подсистемам) и параметризуемые глобальные команды из EDT `src/`.
 * @param edtSrcRoot Корень исходников EDT (содержит `CommonCommands/`, `Subsystems/`, `Documents/`, ...).
 * @param objectTypes Типы основного реквизита формы (например `['DocumentObject.Заказ', 'DocumentRef.Заказ']`).
 * @param itemTypes Типы полей на форме (из `dataPathTypes` и `attributes`).
 */
export async function loadEdtGlobalCommandsCatalog(
	edtSrcRoot: string,
	objectTypes: readonly string[] = [],
	itemTypes: readonly string[] = []
): Promise<EdtGlobalCommandsCatalog> {
	const allCommonCommands = new Map<string, EdtGlobalCommandItem>();
	const allParameterized: EdtGlobalCommandItem[] = [];

	// 1. Общие команды (`CommonCommands/*/*.mdo`)
	const commonCmdDir = path.join(edtSrcRoot, 'CommonCommands');
	try {
		const entries = await fs.readdir(commonCmdDir, { withFileTypes: true });
		await Promise.all(
			entries
				.filter((d) => d.isDirectory())
				.map(async (d) => {
					const mdoPath = path.join(commonCmdDir, d.name, `${d.name}.mdo`);
					try {
						const xml = await fs.readFile(mdoPath, 'utf8');
						const name = extractTag(xml, 'name') || d.name;
						const paramTypes = extractCommandParameterTypes(xml);
						const item: EdtGlobalCommandItem = {
							id: `CommonCommand.${name}`,
							name,
							title: extractRuValue(xml, 'synonym') || name,
							group: extractTag(xml, 'group') || 'ActionsPanelTools',
							representation: extractTag(xml, 'representation') || 'Auto',
							toolTip: extractRuValue(xml, 'toolTip'),
							parameterTypes: paramTypes,
							ownerLabel: 'Общая команда',
						};
						if (paramTypes.length > 0) {
							allParameterized.push(item);
						} else {
							allCommonCommands.set(item.id, item);
						}
					} catch {
						// Пропускаем некорректные/отсутствующие файлы
					}
				})
		);
	} catch {
		// В конфигурации нет общих команд
	}

	// 2. Команды объектов конфигурации (`<commands>` внутри `.mdo`)
	await Promise.all(
		OBJECT_FOLDER_TO_MD_TYPE.map(async ([folder, mdKind]) => {
			const dir = path.join(edtSrcRoot, folder);
			let entries;
			try {
				entries = await fs.readdir(dir, { withFileTypes: true });
			} catch {
				return;
			}
			await Promise.all(
				entries
					.filter((d) => d.isDirectory())
					.map(async (d) => {
						const mdoPath = path.join(dir, d.name, `${d.name}.mdo`);
						try {
							const xml = await fs.readFile(mdoPath, 'utf8');
							const ownerName = extractTag(xml, 'name') || d.name;
							const ownerSynonym = extractRuValue(xml, 'synonym') || ownerName;
							for (const m of xml.matchAll(/<commands>([\s\S]*?)<\/commands>/g)) {
								const block = m[1];
								const cmdName = extractTag(block, 'name');
								if (!cmdName) {
									continue;
								}
								const paramTypes = extractCommandParameterTypes(block);
								const item: EdtGlobalCommandItem = {
									id: `${mdKind}.${ownerName}.Command.${cmdName}`,
									name: cmdName,
									title: extractRuValue(block, 'synonym') || cmdName,
									group: extractTag(block, 'group') || 'FormCommandBarImportant',
									representation: extractTag(block, 'representation') || 'Auto',
									toolTip: extractRuValue(block, 'toolTip'),
									parameterTypes: paramTypes,
									ownerLabel: ownerSynonym,
								};
								if (paramTypes.length > 0) {
									allParameterized.push(item);
								}
							}
						} catch {
							// Пропускаем
						}
					})
			);
		})
	);

	// 3. Подсистемы (`Subsystems/*/*.mdo`) для группировки независимых команд
	const independentSubsystems: EdtSubsystemCommandsGroup[] = [];
	const assignedCommonCmds = new Set<string>();
	const subsystemsDir = path.join(edtSrcRoot, 'Subsystems');
	try {
		const subEntries = await fs.readdir(subsystemsDir, { withFileTypes: true });
		const parsedSubs: Array<{ name: string; title: string; content: string[]; desktop: boolean }> = [];
		await Promise.all(
			subEntries
				.filter((d) => d.isDirectory())
				.map(async (d) => {
					const mdoPath = path.join(subsystemsDir, d.name, `${d.name}.mdo`);
					try {
						const xml = await fs.readFile(mdoPath, 'utf8');
						if (/<includeInCommandInterface>false<\/includeInCommandInterface>/.test(xml)) {
							return;
						}
						const name = extractTag(xml, 'name') || d.name;
						const title = extractRuValue(xml, 'synonym') || name;
						const content = [...xml.matchAll(/<content>([^<]+)<\/content>/g)].map((m) => m[1].trim());
						parsedSubs.push({
							name,
							title,
							content,
							desktop: name === 'Главное' || name === 'Основная',
						});
					} catch {
						// Пропускаем
					}
				})
		);

		parsedSubs.sort((a, b) => {
			if (a.desktop !== b.desktop) {
				return a.desktop ? -1 : 1;
			}
			return a.title.localeCompare(b.title, 'ru');
		});

		for (const sub of parsedSubs) {
			const cmds: EdtGlobalCommandItem[] = [];
			for (const ref of sub.content) {
				const common = allCommonCommands.get(ref);
				if (common) {
					cmds.push(common);
					assignedCommonCmds.add(ref);
				}
			}
			if (cmds.length > 0) {
				cmds.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
				independentSubsystems.push({ name: sub.name, title: sub.title, commands: cmds });
			}
		}
	} catch {
		// Подсистем нет
	}

	const unassigned = [...allCommonCommands.values()]
		.filter((cmd) => !assignedCommonCmds.has(cmd.id))
		.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
	if (unassigned.length > 0) {
		independentSubsystems.push({ name: 'Other', title: 'Прочие общие команды', commands: unassigned });
	}

	// Сопоставляем DocumentObject.Заказ -> DocumentRef.Заказ, CatalogObject.X -> CatalogRef.X
	const normalizeComparableTypes = (rawList: readonly string[]): Set<string> => {
		const out = new Set<string>();
		for (const raw of rawList) {
			const cleaned = raw.trim().replace(/^cfg:/, '');
			if (!cleaned) {
				continue;
			}
			out.add(cleaned);
			out.add(cleaned.replace(/^(\w+)Object\./, '$1Ref.'));
		}
		return out;
	};

	const objTypeSet = normalizeComparableTypes(objectTypes);
	const itemTypeSet = normalizeComparableTypes(itemTypes);

	const parameterizedObject = allParameterized
		.filter((c) => c.parameterTypes.some((t) => objTypeSet.has(t)))
		.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
	const parameterizedItems = allParameterized
		.filter((c) => c.parameterTypes.some((t) => itemTypeSet.has(t)))
		.sort((a, b) => a.title.localeCompare(b.title, 'ru'));

	return {
		independentSubsystems,
		parameterizedObject,
		parameterizedItems,
	};
}
