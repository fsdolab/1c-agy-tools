import type { ProjectRuntimeContext } from '../../../shared/projectRuntimeContext';

/**
 * Заглушка контекста выполнения для контроллера тестов.
 *
 * @param members - Переопределяемые методы и поля
 * @returns Заглушка ProjectRuntimeContext
 */
export function testingRuntime(members: Record<string, unknown> = {}): ProjectRuntimeContext {
	return {
		onDidChangeRuntimeState: () => ({ dispose: () => undefined }),
		onDidChangeActiveEnvironment: () => ({ dispose: () => undefined }),
		launchSummary: () => ({
			envFiles: [],
		}),
		activeEnvironment: () => ({
			files: [],
			variables: {},
		}),
		environmentProblem: () => undefined,
		launchProblem: () => undefined,
		launchEnv: (extra?: NodeJS.ProcessEnv) => ({ ...process.env, ...extra }),
		getIbConnectionValue: async () => undefined,
		getIbCredentials: async () => ({ user: '', password: '' }),
		...members,
	} as unknown as ProjectRuntimeContext;
}
