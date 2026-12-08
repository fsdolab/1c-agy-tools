/**
 * Команды, зарегистрированные в коде без строки в package.json.
 * Общий список для сверки манифеста и списка инструментов MCP.
 */
export const REGISTERED_WITHOUT_DECLARATION: ReadonlySet<string> = new Set([
	'1c-agy-tools.env.status',
	'1c-agy-tools.env.refreshVersion',
	'1c-agy-tools.env.statusBarRefresh',
	'1c-agy-tools.epf.run',
	'1c-agy-tools.metadata.openHttpMethodHandler',
	'1c-agy-tools.server.statusBarRefresh',
	'1c-agy-tools.todo.openLocation',
]);
