/**
 * Единый фасад реестра проектов, раскладки, состояния и адаптера VS Code.
 *
 * Примечание: чистые Node-модули без зависимости от `vscode` должны импортировать
 * напрямую из `./layoutScanner` и `./projectDiscovery`.
 *
 * @module workspace/workspaceProjectRegistry
 */

export * from './layoutScanner';
export * from './projectDiscovery';
export * from './activeProjectState';
export * from './projectContextAdapter';
