/**
 * Опциональные конфигурации запуска (.vscode/launch.json) для проектов 1С:EDT и Конфигуратора.
 */

import { DEBUG_TYPE } from '../debug/debugConstants';

/** Пресет конфигурации запуска VS Code для 1С */
export interface LaunchConfigOption {
	id: string;
	label: string;
	description: string;
	configuration: Record<string, unknown>;
}

/** Пресеты отладки 1С (RDBG) для .vscode/launch.json */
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

/**
 * Добавляет к базовому объекту launch.json выбранные конфигурации без дублирования имён.
 *
 * @param base - Базовый объект `.vscode/launch.json`
 * @param selectedIds - Идентификаторы выбранных конфигураций
 * @returns Новый объект launch.json
 */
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
