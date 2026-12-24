/**
 * Чистый Node-сканер feature-файлов Gherkin (Vanessa Automation).
 *
 * Однопроходный потоковый построчный разбор без зависимости от `vscode` и
 * с ограниченным по размеру кэшем по `(mtimeMs, size)`.
 *
 * @module testing/core/gherkinScanner
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { DiscoveredCase, DiscoveredFile } from './bslTestScanner';

export type { DiscoveredCase, DiscoveredFile } from './bslTestScanner';

/** Ключевые слова заголовка функционала (русский и английский Gherkin). */
const FEATURE_KEYWORDS = ['Функционал', 'Функциональность', 'Функция', 'Свойство', 'Feature'];

/** Ключевые слова сценария (длинные идут раньше). */
const SCENARIO_KEYWORDS = [
	'Структура сценария',
	'Шаблон сценария',
	'Сценарий',
	'Пример',
	'Scenario Outline',
	'Scenario Template',
	'Scenario',
	'Example',
];

const MAX_CACHE_ENTRIES = 512;

interface GherkinCacheEntry {
	mtimeMs: number;
	size: number;
	value: DiscoveredFile | undefined;
}

const featureFileCache = new Map<string, GherkinCacheEntry>();

function normalizeCachePath(filePath: string): string {
	const resolved = path.resolve(filePath);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function setBoundedCache(key: string, entry: GherkinCacheEntry): void {
	if (featureFileCache.has(key)) {
		featureFileCache.delete(key);
	} else if (featureFileCache.size >= MAX_CACHE_ENTRIES) {
		const oldest = featureFileCache.keys().next().value;
		if (oldest !== undefined) {
			featureFileCache.delete(oldest);
		}
	}
	featureFileCache.set(key, entry);
}

/**
 * Сбрасывает запись кэша Gherkin-сканера для файла или весь кэш.
 */
export function invalidateGherkinScannerCache(filePath?: string): void {
	if (filePath === undefined) {
		featureFileCache.clear();
		return;
	}
	featureFileCache.delete(normalizeCachePath(filePath));
}

/**
 * Полностью очищает кэш Gherkin-сканера.
 */
export function clearGherkinScannerCache(): void {
	featureFileCache.clear();
}

function forEachLine(text: string, visit: (line: string, lineIndex: number) => void): void {
	let lineIndex = 0;
	let start = 0;
	const len = text.length;
	for (let i = 0; i < len; i++) {
		const ch = text.charCodeAt(i);
		if (ch === 13 /* \r */ || ch === 10 /* \n */) {
			visit(text.slice(start, i), lineIndex++);
			if (ch === 13 && i + 1 < len && text.charCodeAt(i + 1) === 10) {
				i++;
			}
			start = i + 1;
		}
	}
	visit(text.slice(start), lineIndex);
}

function matchKeyword(trimmed: string, keywords: readonly string[]): string | undefined {
	for (const keyword of keywords) {
		if (trimmed.startsWith(keyword)) {
			const rest = trimmed.slice(keyword.length).trimStart();
			if (rest.startsWith(':')) {
				return rest.slice(1).trim();
			}
		}
	}
	return undefined;
}

/**
 * Разбирает содержимое feature-файла за один потоковый проход.
 *
 * @param content - Содержимое файла (BOM допустим)
 * @returns Структура файла или undefined, если в файле нет ни функционала, ни сценариев
 */
export function parseFeatureFile(content: string): DiscoveredFile | undefined {
	const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;

	let label: string | undefined;
	let labelLine: number | undefined;
	const cases: DiscoveredCase[] = [];
	let pendingTags: string[] = [];

	forEachLine(text, (line, lineIndex) => {
		const trimmed = line.trim();
		if (trimmed.length === 0) {
			return;
		}

		if (trimmed.startsWith('@')) {
			const tags = trimmed
				.split(/\s+/)
				.filter((part) => part.startsWith('@'))
				.map((part) => part.slice(1))
				.filter((tag) => tag.length > 0);
			pendingTags.push(...tags);
			return;
		}

		if (trimmed.startsWith('#')) {
			return;
		}

		const scenarioName = matchKeyword(trimmed, SCENARIO_KEYWORDS);
		if (scenarioName !== undefined) {
			if (scenarioName.length > 0) {
				cases.push({
					name: scenarioName,
					line: lineIndex,
					tags: pendingTags.length > 0 ? pendingTags : undefined,
				});
			}
			pendingTags = [];
			return;
		}

		if (label === undefined) {
			const featureName = matchKeyword(trimmed, FEATURE_KEYWORDS);
			if (featureName !== undefined && featureName.length > 0) {
				label = featureName;
				labelLine = lineIndex;
				pendingTags = [];
			}
		}
	});

	if (label === undefined && cases.length === 0) {
		return undefined;
	}

	return { label, labelLine, cases };
}

/**
 * Асинхронно читает и разбирает `.feature`-файл с кэшем по `(mtimeMs, size)`.
 */
export async function scanFeatureFile(filePath: string): Promise<DiscoveredFile | undefined> {
	const resolved = path.resolve(filePath);
	const key = normalizeCachePath(resolved);
	const stat = await fs.stat(resolved);
	const cached = featureFileCache.get(key);
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
		featureFileCache.delete(key);
		featureFileCache.set(key, cached);
		return cached.value;
	}
	const content = await fs.readFile(resolved, 'utf8');
	const parsed = parseFeatureFile(content);
	setBoundedCache(key, { mtimeMs: stat.mtimeMs, size: stat.size, value: parsed });
	return parsed;
}
