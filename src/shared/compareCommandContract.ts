/**
 * Общий контракт команды открытия окна сравнения и объединения проектов.
 *
 * Чистый Node-модуль без импорта `vscode`, используемый в панелях «Проекты»,
 * «Информационные базы» и в модуле `compare`.
 *
 * @module compareCommandContract
 */

export const COMPARE_OPEN_COMMAND = '1c-agy-tools.compare.open';

export type SharedCompareSourceKind =
	| 'workspaceProject'
	| 'fileSystem'
	| 'infobase'
	| 'configFile'
	| 'gitRef';

export interface CompareOpenSourceArg {
	readonly kind: SharedCompareSourceKind;
	readonly target: string;
	readonly label?: string;
	readonly gitRef?: string;
	readonly ibUser?: string;
}

export interface CompareOpenArgs {
	readonly mode?: 'twoWay' | 'threeWay';
	readonly preset?: 'default' | 'erpUpgrade3Way';
	readonly main?: CompareOpenSourceArg;
	readonly other?: CompareOpenSourceArg;
	readonly ancestor?: CompareOpenSourceArg;
}
