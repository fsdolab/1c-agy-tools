/**
 * Чистая логика интеграции с 1С:СППР (файловый обмен требованиями, сценариями .feature,
 * библиотекой шагов Vanessa Automation и отчётами spprreport).
 * Не зависит от VS Code API и покрывается тестами в Node.js.
 * @module spprCore
 */

import * as fs from 'node:fs/promises';
import * as fssync from 'node:fs';
import * as path from 'node:path';
import { globSync } from 'glob';

/** Итог импорта из 1С:СППР в проект 1C:EDT. */
export interface SpprImportResult {
	featuresCopied: number;
	requirementFilesFound: number;
	targetFeaturesDir: string;
	requirementsMarkdownPath?: string;
}

/** Итог экспорта библиотеки шагов для 1С:СППР. */
export interface SpprStepsExportResult {
	stepsCount: number;
	outputFilePath: string;
}

/** Сводка отчёта прогона для обратной загрузки в 1С:СППР. */
export interface SpprReportStatus {
	reportDir: string;
	exists: boolean;
	reportFiles: string[];
}

/** Описание шага сценария для выгрузки в справочник СППР. */
export interface SpprStepDefinition {
	name: string;
	file: string;
	kind: 'Дано' | 'Когда' | 'Тогда' | 'И' | 'Шаг';
}

const STEP_LINE_RE = /^\s*(?:Дано|Допустим|Пусть|Когда|Если|Тогда|То|И|Но|А|Given|When|Then|And|But)\s+(.+)$/i;

function detectStepKind(line: string): SpprStepDefinition['kind'] {
	const trimmed = line.trim();
	if (/^(?:Дано|Допустим|Пусть|Given)(?=\s|$)/i.test(trimmed)) {
		return 'Дано';
	}
	if (/^(?:Когда|Если|When)(?=\s|$)/i.test(trimmed)) {
		return 'Когда';
	}
	if (/^(?:Тогда|То|Then)(?=\s|$)/i.test(trimmed)) {
		return 'Тогда';
	}
	if (/^(?:И|Но|А|And|But)(?=\s|$)/i.test(trimmed)) {
		return 'И';
	}
	return 'Шаг';
}

/**
 * Извлекает заголовок функционала из .feature файла.
 */
function extractFeatureTitle(content: string, fallback: string): string {
	for (const rawLine of content.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (/^(?:Функционал|Feature):/i.test(line)) {
			return line;
		}
	}
	return fallback;
}

/**
 * Импортирует `.feature` сценарии и требования из каталога обмена 1С:СППР
 * в каталог тестов проекта 1C:EDT (`features/sppr/`), а также формирует
 * сводку `SPPR_Requirements.md` в `edtOutputDir` (если указан).
 */
export async function importSpprScenariosAndRequirements(
	projectRoot: string,
	spprExchangeDir: string,
	edtOutputDir?: string,
	featuresSubdir: string = path.join('features', 'sppr')
): Promise<SpprImportResult> {
	const sourceDir = path.resolve(projectRoot, spprExchangeDir);
	if (!fssync.existsSync(sourceDir)) {
		throw new Error(`Каталог обмена с 1С:СППР не найден: ${sourceDir}`);
	}

	const targetFeaturesDir = path.resolve(projectRoot, featuresSubdir);
	await fs.mkdir(targetFeaturesDir, { recursive: true });

	const featureFiles = globSync('**/*.feature', { cwd: sourceDir, nodir: true }).sort();
	const markdownLines: string[] = [
		'# Требования и сценарии 1С:СППР',
		'',
		`Источник обмена: \`${sourceDir}\``,
		'',
	];

	if (featureFiles.length > 0) {
		markdownLines.push('## Импортированные BDD-сценарии (.feature)', '');
	}

	let featuresCopied = 0;
	for (const rel of featureFiles) {
		const srcFile = path.join(sourceDir, rel);
		const destFile = path.join(targetFeaturesDir, rel);
		await fs.mkdir(path.dirname(destFile), { recursive: true });
		const content = await fs.readFile(srcFile, 'utf8');
		await fs.writeFile(destFile, content, 'utf8');
		featuresCopied += 1;

		const title = extractFeatureTitle(content, path.basename(rel, '.feature'));
		markdownLines.push(`- \`${rel.replaceAll('\\', '/')}\` — ${title}`);
	}

	const reqFiles = globSync('**/*.{json,md,xml}', {
		cwd: sourceDir,
		nodir: true,
		ignore: ['**/spprreport/**', '**/va_steps.json'],
	}).sort();

	if (reqFiles.length > 0) {
		markdownLines.push('', '## Файлы требований СППР', '');
		for (const rel of reqFiles) {
			markdownLines.push(`- \`${rel.replaceAll('\\', '/')}\``);
		}
	}

	let requirementsMarkdownPath: string | undefined;
	if (edtOutputDir && (featuresCopied > 0 || reqFiles.length > 0)) {
		const resolvedOutDir = path.resolve(projectRoot, edtOutputDir);
		await fs.mkdir(resolvedOutDir, { recursive: true });
		requirementsMarkdownPath = path.join(resolvedOutDir, 'SPPR_Requirements.md');
		await fs.writeFile(requirementsMarkdownPath, markdownLines.join('\n') + '\n', 'utf8');
	}

	return {
		featuresCopied,
		requirementFilesFound: reqFiles.length,
		targetFeaturesDir,
		requirementsMarkdownPath,
	};
}

/**
 * Собирает уникальные шаги Gherkin из `.feature`-файлов проекта EDT и сохраняет
 * JSON-библиотеку шагов для загрузки в справочник «Шаги сценариев пользователя» 1С:СППР.
 */
export async function exportVanessaStepsForSppr(
	projectRoot: string,
	spprExchangeDir: string,
	featuresSubdir: string = 'features'
): Promise<SpprStepsExportResult> {
	const exchangeRoot = path.resolve(projectRoot, spprExchangeDir);
	await fs.mkdir(exchangeRoot, { recursive: true });

	const featuresDir = path.resolve(projectRoot, featuresSubdir);
	const featureFiles = fssync.existsSync(featuresDir)
		? globSync('**/*.feature', { cwd: featuresDir, nodir: true }).sort()
		: [];

	const seen = new Map<string, SpprStepDefinition>();
	for (const rel of featureFiles) {
		const full = path.join(featuresDir, rel);
		const content = await fs.readFile(full, 'utf8');
		for (const line of content.split(/\r?\n/)) {
			const match = STEP_LINE_RE.exec(line);
			if (!match) {
				continue;
			}
			const stepText = match[1].trim();
			if (!stepText || seen.has(stepText)) {
				continue;
			}
			seen.set(stepText, {
				name: stepText,
				file: rel.replaceAll('\\', '/'),
				kind: detectStepKind(line),
			});
		}
	}

	const outputFilePath = path.join(exchangeRoot, 'va_steps.json');
	const payload = {
		generatedAt: new Date().toISOString(),
		source: 'Vanessa Automation 1.2.043.1',
		steps: [...seen.values()],
	};
	await fs.writeFile(outputFilePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');

	return {
		stepsCount: seen.size,
		outputFilePath,
	};
}

/**
 * Проверяет наличие выгруженных отчётов тестирования (`spprreport`) для передачи в 1С:СППР.
 */
export function collectSpprTestReportStatus(
	projectRoot: string,
	spprExchangeDir: string
): SpprReportStatus {
	const reportDir = path.join(path.resolve(projectRoot, spprExchangeDir), 'spprreport');
	if (!fssync.existsSync(reportDir)) {
		return { reportDir, exists: false, reportFiles: [] };
	}
	const reportFiles = globSync('**/*', { cwd: reportDir, nodir: true })
		.map((rel) => rel.replaceAll('\\', '/'))
		.sort();
	return {
		reportDir,
		exists: true,
		reportFiles,
	};
}
