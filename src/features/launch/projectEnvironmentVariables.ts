/**
 * Подсказки переменных среды для `.env` файлов проекта 1С.
 *
 * @module launch/projectEnvironmentVariables
 */

const DEFAULT_DOTENV_VARIABLES: readonly string[] = [
	'DEV_IB_CONNECTION',
	'DEV_IB_USER',
	'DEV_IB_PASSWORD',
	'ONEC_VERSION',
	'ONEC_BIN_PATH',
	'YAXUNIT_CONFIG_PATH',
];

/**
 * Переменные среды, актуальные для конфигурации запусков проекта 1С.
 *
 * @param _root - Корень проекта
 * @returns Имена переменных по алфавиту
 */
export async function projectEnvironmentVariables(_root: string): Promise<string[]> {
	return [...DEFAULT_DOTENV_VARIABLES].sort((a, b) => a.localeCompare(b));
}
