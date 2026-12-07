/**
 * Публичный API расширения 1C-AGY Tools для других расширений.
 */
export interface AgyToolsApi {
	/** Оставлен для обратной совместимости; канал внешнего MCP отключён в пользу AGY. */
	getMcpWindow(): Promise<string | undefined>;
}

/**
 * Собирает API расширения.
 */
export function createExtensionApi(): AgyToolsApi {
	return {
		getMcpWindow: async () => undefined,
	};
}
