import * as vscode from 'vscode';
import { registerTestingFeature } from '../features/testing/registerTestingFeature';

/**
 * Результат регистрации потока тестирования
 */
export interface TestingFlow {
	testingFeatureDisposables: vscode.Disposable[];
	/** Пересобрать дерево тестов (например, после создания проекта из палитры) */
	rebuildTesting: () => void;
}

/**
 * Регистрирует интеграцию с панелью тестирования VS Code
 *
 * @param isProjectRef - Мутируемая ссылка «открыт проект 1С»
 * @returns Disposable'ы фичи и коллбэк пересборки дерева
 */
export function registerTestingFlow(
	isProjectRef: { current: boolean },
	context?: vscode.ExtensionContext
): TestingFlow {
	const { disposables, rebuild } = registerTestingFeature({ isProjectRef, context });
	return { testingFeatureDisposables: disposables, rebuildTesting: rebuild };
}
