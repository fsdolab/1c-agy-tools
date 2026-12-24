import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { findMissingAdoptedReferences } from '../metadata/edtObjectBelonging';

export type BslEdtIssueSeverity = 'error' | 'warning';

export interface BslEdtIssue {
	readonly line: number;
	readonly column: number;
	readonly length: number;
	readonly severity: BslEdtIssueSeverity;
	readonly code: string;
	readonly message: string;
}

const WB_L = '(?<![A-Za-zА-Яа-яЁё0-9_])';
const WB_R = '(?![A-Za-zА-Яа-яЁё0-9_])';
const QUERY_START_RE = new RegExp(`^\\s*(?:[А-Яа-яЁёA-Za-z_][А-Яа-яЁёA-Za-z0-9_.]*\\s*=\\s*)?"\\s*(?:ВЫБРАТЬ|SELECT)${WB_R}`, 'i');
const CONTINUATION_RE = /^\s*(?:\||\/\/)/;
const EXT_ANNOTATION_RE = /^\s*&(Перед|После|Вместо|ИзменениеИКонтроль|Before|After|Instead|ChangeAndValidate)\s*(?:\(([^)]*)\))?/i;
const PROC_END_RE = new RegExp(`^\\s*(?:КонецПроцедуры|КонецФункции|EndProcedure|EndFunction)${WB_R}`, 'i');

function extractBslStringBlocks(lines: readonly string[]): Array<{ startLine: number; text: string }> {
	const blocks: Array<{ startLine: number; text: string }> = [];
	for (let i = 0; i < lines.length; i += 1) {
		if (!QUERY_START_RE.test(lines[i])) {
			continue;
		}
		const collected: string[] = [];
		const startLine = i;
		let j = i;
		while (j < lines.length) {
			const raw = lines[j];
			if (j > startLine && !CONTINUATION_RE.test(raw)) {
				break;
			}
			const trimmed = raw.trim();
			if (!trimmed.startsWith('//')) {
				const cleaned = trimmed
					.replace(/^(?:[А-Яа-яЁёA-Za-z_][А-Яа-яЁёA-Za-z0-9_.]*\s*=\s*)?"/, '')
					.replace(/^\|/, '')
					.replace(/";\s*$/, '')
					.replace(/"\s*$/, '');
				collected.push(cleaned);
			}
			if (/";\s*(?:\/\/.*)?$/.test(trimmed)) {
				j += 1;
				break;
			}
			j += 1;
		}
		blocks.push({ startLine, text: collected.join('\n') });
		i = Math.max(i, j - 1);
	}
	return blocks;
}

function checkQueryBlock(block: { startLine: number; text: string }, issues: BslEdtIssue[]): void {
	const text = block.text;
	const topParamMatch = new RegExp(`${WB_L}(?:ПЕРВЫЕ|TOP)\\s+(&[A-Za-zА-Яа-яЁё0-9_]+)`, 'i').exec(text);
	if (topParamMatch) {
		issues.push({
			line: block.startLine,
			column: 0,
			length: 20,
			severity: 'error',
			code: 'ql-top-parameter',
			message: `После ПЕРВЫЕ / TOP требуется числовая константа, а не параметр ${topParamMatch[1]} (QlInBsl).`,
		});
	}

	if (new RegExp(`\\{\\s*(?:ВЫБРАТЬ|SELECT|ГДЕ|WHERE|ХАРАКТЕРИСТИКИ|CHARACTERISTICS)${WB_R}`, 'i').test(text)) {
		issues.push({
			line: block.startLine,
			column: 0,
			length: 20,
			severity: 'warning',
			code: 'ql-dcs-syntax-in-bsl',
			message: 'Секции `{...}` относятся к грамматике СКД (QlDcs) и не поддерживаются в обычных запросах BSL.',
		});
	}

	// Проверка баланса скобок и Выбор..Конец без строковых литералов
	const stripped = text.replace(/"(?:""|[^"])*"/g, '""');
	let parens = 0;
	for (const ch of stripped) {
		if (ch === '(') {
			parens += 1;
		} else if (ch === ')') {
			parens -= 1;
			if (parens < 0) {
				issues.push({
					line: block.startLine,
					column: 0,
					length: 20,
					severity: 'error',
					code: 'ql-unbalanced-parens',
					message: 'В тексте запроса BSL обнаружена лишняя закрывающая скобка `)`.',
				});
				break;
			}
		}
	}
	if (parens > 0) {
		issues.push({
			line: block.startLine,
			column: 0,
			length: 20,
			severity: 'error',
			code: 'ql-unbalanced-parens',
			message: 'В тексте запроса BSL не закрыта круглая скобка `(`.',
		});
	}

	let caseDepth = 0;
	for (const wordMatch of stripped.matchAll(new RegExp(`${WB_L}(ВЫБОР|CASE|КОНЕЦ|END)${WB_R}`, 'gi'))) {
		const word = wordMatch[1].toUpperCase();
		if (word === 'ВЫБОР' || word === 'CASE') {
			caseDepth += 1;
		} else {
			caseDepth -= 1;
			if (caseDepth < 0) {
				issues.push({
					line: block.startLine,
					column: 0,
					length: 20,
					severity: 'error',
					code: 'ql-unbalanced-case',
					message: 'В тексте запроса BSL лишнее ключевое слово `Конец` / `End` без `Выбор` / `Case`.',
				});
				break;
			}
		}
	}
	if (caseDepth > 0) {
		issues.push({
			line: block.startLine,
			column: 0,
			length: 20,
			severity: 'error',
			code: 'ql-unbalanced-case',
			message: 'В тексте запроса BSL не закрыта конструкция `Выбор ... Конец`.',
		});
	}
}

function checkExtensionAnnotations(lines: readonly string[], issues: BslEdtIssue[]): void {
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i];
		const match = EXT_ANNOTATION_RE.exec(line);
		if (!match) {
			continue;
		}
		const annName = match[1];
		const arg = (match[2] ?? '').trim();
		const targetMatch = /^"([^"]+)"$/.exec(arg);
		if (!targetMatch || !targetMatch[1].trim()) {
			issues.push({
				line: i,
				column: line.indexOf('&'),
				length: line.trim().length,
				severity: 'error',
				code: 'bsl-ext-empty-target',
				message: `Аннотация расширения &${annName} требует непустое имя перехватываемого метода в кавычках.`,
			});
		}

		const upper = annName.toUpperCase();
		if (upper === 'ИЗМЕНЕНИЕИКОНТРОЛЬ' || upper === 'CHANGEANDVALIDATE') {
			let hasDirective = false;
			for (let j = i + 1; j < lines.length; j += 1) {
				if (new RegExp(`#(?:Вставка|Удаление|Insert|Delete)${WB_R}`, 'i').test(lines[j])) {
					hasDirective = true;
					break;
				}
				if (PROC_END_RE.test(lines[j])) {
					break;
				}
			}
			if (!hasDirective) {
				issues.push({
					line: i,
					column: line.indexOf('&'),
					length: line.trim().length,
					severity: 'warning',
					code: 'bsl-ext-missing-directive',
					message: 'В методе с &ИзменениеИКонтроль отсутствуют директивы #Вставка / #Удаление.',
				});
			}
		}
	}
}

/**
 * Быстрая локальная диагностика BSL-модуля: синтаксис встроенных запросов и аннотации расширений CFE.
 */
export function analyzeBslEdtIssues(text: string): BslEdtIssue[] {
	const lines = text.split(/\r?\n/);
	const issues: BslEdtIssue[] = [];
	for (const block of extractBslStringBlocks(lines)) {
		checkQueryBlock(block, issues);
	}
	checkExtensionAnnotations(lines, issues);
	return issues;
}

/**
 * Проверяет `.mdo`-файл CFE-расширения на наличие ссылок на незаимствованные объекты основной конфигурации.
 */
export function analyzeMdoCfeIssues(mdoXml: string, configurationMdoXml: string): BslEdtIssue[] {
	if (!/<configurationExtensionPurpose\b/i.test(configurationMdoXml)) {
		return [];
	}
	const missing = findMissingAdoptedReferences(mdoXml, configurationMdoXml);
	return missing.map((ref) => ({
		line: 0,
		column: 0,
		length: 1,
		severity: 'warning',
		code: 'cfe-missing-adopted-ref',
		message: `Объект основной конфигурации «${ref}» используется в расширении, но не заимствован (objectBelonging = Adopted) в Configuration.mdo.`,
	}));
}

async function findEnclosingConfigurationMdo(mdoFsPath: string): Promise<string | undefined> {
	let dir = path.dirname(mdoFsPath);
	for (let i = 0; i < 5; i += 1) {
		const candidate = path.join(dir, 'Configuration', 'Configuration.mdo');
		try {
			return await fs.readFile(candidate, 'utf8');
		} catch {
			const parent = path.dirname(dir);
			if (parent === dir) {
				break;
			}
			dir = parent;
		}
	}
	return undefined;
}

/**
 * Поставщик локальной диагностики `.bsl` в панели Problems VS Code без запуска внешних утилит.
 */
export class BslEdtDiagnostics implements vscode.Disposable {
	private readonly collection = vscode.languages.createDiagnosticCollection('1c-edt-bsl');
	private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly disposables: vscode.Disposable[] = [];

	constructor() {
		this.disposables.push(
			this.collection,
			vscode.workspace.onDidOpenTextDocument((doc) => this.update(doc)),
			vscode.workspace.onDidSaveTextDocument((doc) => this.update(doc)),
			vscode.workspace.onDidChangeTextDocument((event) => this.scheduleUpdate(event.document)),
			vscode.workspace.onDidCloseTextDocument((doc) => {
				this.collection.delete(doc.uri);
				const key = doc.uri.toString();
				const timer = this.timers.get(key);
				if (timer) {
					clearTimeout(timer);
					this.timers.delete(key);
				}
			})
		);

		for (const doc of vscode.workspace.textDocuments) {
			this.update(doc);
		}
	}

	private isBslDocument(doc: vscode.TextDocument): boolean {
		return doc.languageId === 'bsl' || doc.fileName.toLowerCase().endsWith('.bsl');
	}

	private isMdoDocument(doc: vscode.TextDocument): boolean {
		const lower = doc.fileName.toLowerCase();
		return lower.endsWith('.mdo') && !lower.endsWith('configuration.mdo');
	}

	private scheduleUpdate(doc: vscode.TextDocument): void {
		if (!this.isBslDocument(doc) && !this.isMdoDocument(doc)) {
			return;
		}
		const key = doc.uri.toString();
		const prev = this.timers.get(key);
		if (prev) {
			clearTimeout(prev);
		}
		this.timers.set(
			key,
			setTimeout(() => {
				this.timers.delete(key);
				this.update(doc);
			}, 400)
		);
	}

	private update(doc: vscode.TextDocument): void {
		if (this.isMdoDocument(doc)) {
			void this.updateMdo(doc);
			return;
		}
		if (!this.isBslDocument(doc)) {
			return;
		}
		const issues = analyzeBslEdtIssues(doc.getText());
		this.setDiagnostics(doc.uri, issues);
	}

	private async updateMdo(doc: vscode.TextDocument): Promise<void> {
		const cfgXml = await findEnclosingConfigurationMdo(doc.fileName);
		if (!cfgXml) {
			this.collection.delete(doc.uri);
			return;
		}
		const issues = analyzeMdoCfeIssues(doc.getText(), cfgXml);
		this.setDiagnostics(doc.uri, issues);
	}

	private setDiagnostics(uri: vscode.Uri, issues: readonly BslEdtIssue[]): void {
		const diagnostics = issues.map((issue) => {
			const range = new vscode.Range(issue.line, Math.max(0, issue.column), issue.line, Math.max(1, issue.column + issue.length));
			const diag = new vscode.Diagnostic(
				range,
				issue.message,
				issue.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning
			);
			diag.source = '1C-AGY EDT';
			diag.code = issue.code;
			return diag;
		});
		this.collection.set(uri, diagnostics);
	}

	public dispose(): void {
		for (const timer of this.timers.values()) {
			clearTimeout(timer);
		}
		this.timers.clear();
		for (const d of this.disposables) {
			d.dispose();
		}
	}
}
