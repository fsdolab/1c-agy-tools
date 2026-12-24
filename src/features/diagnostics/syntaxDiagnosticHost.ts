/**
 * Тонкий VS Code host для публикации находок синтаксического контроля 1С
 * в `DiagnosticCollection` панели Problems (`0 sync_fs`).
 *
 * Использует чистый движок {@link module:diagnostics/syntaxCheckEngine}:
 * - быстрое O(1)-разрешение модулей через `tryGetWorkspaceMetadataIndex(root)`,
 * - прозрачный fallback на `resolveMetadataInRoots` при холодном индексе или выгрузке Конфигуратора,
 * - привязку находок к позициям идентификаторов в `.bsl` через `LineMap`.
 *
 * @module diagnostics/syntaxDiagnosticHost
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { CompactCatalogSnapshot } from '../../shared/metadataIndexContract';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { BASE_DOTENV_FILE } from '../../shared/runtime/envConfigStore';
import { logger } from '../../shared/runtime/structuredLogger';
import {
	onDidChangeCurrentProject,
	outsideProject,
	runWithProject,
} from '../../shared/workspace/activeProjectState';
import {
	CONVENTIONAL_PATHS,
	resolveProjectLayout,
	type SourceRoot,
} from '../../shared/workspace/layoutScanner';
import { projectConfiguration } from '../../shared/workspace/projectContextAdapter';
import { tryGetWorkspaceMetadataIndex } from '../metadata/workspaceMetadataIndexHost';
import { resolveConfigPath } from '../testing/core/testPlanScheduler';
import { resolveMetadataInRoots } from '../tools/sourceTerminalLinkResolver';
import { BslEdtDiagnostics } from './bslEdtDiagnostics';
import {
	buildMetadataTargetIndex,
	extractQuotedIdentifier,
	findIdentifierOffsets,
	LineMap,
	parseSyntaxCheckFindings,
	resolveMetadataFromIndex,
	type MetadataTargetIndex,
	type SyntaxCheckFinding,
	type SyntaxCheckSeverity,
} from './syntaxCheckEngine';

const log = logger.scope('syntax-check');

const DIAGNOSTIC_SOURCE = '1С: синтаксический контроль';

interface ResolvedTarget {
	readonly uri: vscode.Uri;
	readonly resolved: boolean;
}

/**
 * Диагностика синтаксического контроля в панели Problems.
 */
export class SyntaxCheckDiagnostics implements vscode.Disposable {
	private readonly collection: vscode.DiagnosticCollection;
	private readonly disposables: vscode.Disposable[] = [];
	private readonly reconfigurableListeners: vscode.Disposable[] = [];
	private generation = 0;

	constructor(private readonly runtime: ProjectRuntimeContext) {
		this.collection = vscode.languages.createDiagnosticCollection('1c-syntax-check');
		this.disposables.push(
			this.collection,
			this.runtime.onDidChangeActiveEnvironment(() => void this.reconfigure()),
			this.runtime.onDidChangeRuntimeState(() => void this.reconfigure()),
			onDidChangeCurrentProject(() => {
				this.collection.clear();
				void this.reconfigure();
			}),
			vscode.workspace.onDidChangeConfiguration((event) => {
				if (
					event.affectsConfiguration('1c-agy-tools.test.syntaxCheck') ||
					event.affectsConfiguration('1c-agy-tools.path.out')
				) {
					void this.reconfigure();
				}
			})
		);

		void this.reconfigure();
	}

	private async reconfigure(): Promise<void> {
		const generation = ++this.generation;
		const root = outsideProject(() => this.runtime.getWorkspaceRoot());

		for (const listener of this.reconfigurableListeners.splice(0)) {
			listener.dispose();
		}
		if (!root) {
			this.collection.clear();
			return;
		}

		await runWithProject(root, async () => {
			const junitAbs = await this.resolveJunitPath(root);
			if (generation !== this.generation) {
				return;
			}

			const envFiles = this.runtime.getActiveEnvFiles();
			const envPattern =
				envFiles.length > 1 ? `{${envFiles.join(',')}}` : envFiles[0] ?? BASE_DOTENV_FILE;
			const envWatcher = vscode.workspace.createFileSystemWatcher(
				new vscode.RelativePattern(root, envPattern)
			);
			const listeners: vscode.Disposable[] = [
				envWatcher,
				envWatcher.onDidChange(() => void this.reconfigure()),
				envWatcher.onDidCreate(() => void this.reconfigure()),
				envWatcher.onDidDelete(() => void this.reconfigure()),
			];

			if (!junitAbs) {
				this.collection.clear();
				this.reconfigurableListeners.push(...listeners);
				return;
			}

			const junitWatcher = vscode.workspace.createFileSystemWatcher(
				buildWatchPattern(root, junitAbs)
			);
			listeners.push(
				junitWatcher,
				junitWatcher.onDidChange(() => void this.refreshRoot(root, generation)),
				junitWatcher.onDidCreate(() => void this.refreshRoot(root, generation)),
				junitWatcher.onDidDelete(() => {
					if (generation === this.generation) {
						this.clear();
					}
				})
			);
			this.reconfigurableListeners.push(...listeners);

			await this.refreshRoot(root, generation);
		});
	}

	private async resolveJunitPath(root: string): Promise<string | undefined> {
		const config = projectConfiguration(root);
		const fromSetting = config.get<string>('test.syntaxCheck.junitPath', '').trim();
		const fromEnv =
			this.runtime.activeEnvironment().variables['SYNTAX_CHECK_JUNIT_PATH']?.trim();
		const configured =
			fromSetting ||
			fromEnv ||
			path.join(this.runtime.getOutPath(), 'syntax-check', 'junit.xml');
		return resolveConfigPath(configured, root);
	}

	/**
	 * Перечитывает отчёт проекта и публикует диагностику (или очищает, если отчёта нет).
	 */
	public refresh(): Promise<void> {
		return this.refreshRoot(this.runtime.getWorkspaceRoot());
	}

	private async refreshRoot(root: string | undefined, generation?: number): Promise<void> {
		const isCurrent = (): boolean => generation === undefined || generation === this.generation;
		if (!root) {
			this.collection.clear();
			return;
		}

		await runWithProject(root, async () => {
			const junitAbs = await this.resolveJunitPath(root);
			if (!junitAbs) {
				if (isCurrent()) {
					this.collection.clear();
				}
				return;
			}

			let xml: string;
			try {
				xml = await fs.readFile(junitAbs, 'utf8');
			} catch {
				if (isCurrent()) {
					this.collection.clear();
				}
				return;
			}

			let findings: SyntaxCheckFinding[];
			try {
				findings = parseSyntaxCheckFindings(xml);
			} catch (error) {
				log.warn(`не удалось разобрать ${junitAbs}: ${(error as Error).message}`);
				return;
			}

			if (isCurrent()) {
				await this.publish(findings, root, isCurrent);
			}
		});
	}

	private async publish(
		findings: SyntaxCheckFinding[],
		root: string,
		isCurrent: () => boolean
	): Promise<void> {
		const snapshot = tryGetWorkspaceMetadataIndex(root)?.tryGetCatalogSnapshot();
		const targetIndex = snapshot ? buildMetadataTargetIndex(snapshot) : undefined;

		let cachedRoots: SourceRoot[] | undefined;
		const getRoots = async (): Promise<SourceRoot[]> => {
			if (!cachedRoots) {
				cachedRoots = await sourceRoots(root);
			}
			return cachedRoots;
		};

		const fallbackUri = await resolveFallbackUri(root, snapshot, getRoots);
		if (!isCurrent()) {
			return;
		}

		const targetCache = new Map<string, ResolvedTarget>();
		const byFile = new Map<
			string,
			{ readonly target: ResolvedTarget; readonly findings: SyntaxCheckFinding[] }
		>();

		for (const finding of findings) {
			let target = targetCache.get(finding.metadataPath);
			if (!target) {
				target = await resolveTarget(
					finding.metadataPath,
					targetIndex,
					getRoots,
					fallbackUri
				);
				targetCache.set(finding.metadataPath, target);
			}
			const key = target.uri.toString();
			let group = byFile.get(key);
			if (!group) {
				group = { target, findings: [] };
				byFile.set(key, group);
			}
			group.findings.push(finding);
		}

		if (!isCurrent()) {
			return;
		}

		this.collection.clear();
		for (const { target, findings: fileFindings } of byFile.values()) {
			const diagnostics = target.resolved
				? await this.buildLocatedDiagnostics(target.uri, fileFindings)
				: fileFindings.map((finding) =>
						this.makeDiagnostic(
							new vscode.Range(0, 0, 0, 0),
							`${finding.metadataPath}: ${finding.message}`,
							finding
						)
				  );
			if (!isCurrent()) {
				return;
			}
			this.collection.set(target.uri, diagnostics);
		}
	}

	private async buildLocatedDiagnostics(
		uri: vscode.Uri,
		fileFindings: SyntaxCheckFinding[]
	): Promise<vscode.Diagnostic[]> {
		let text: string | undefined;
		try {
			const raw = await fs.readFile(uri.fsPath, 'utf8');
			text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
		} catch {
			text = undefined;
		}

		const diagnostics: vscode.Diagnostic[] = [];
		const topOfFile = new vscode.Range(0, 0, 0, 0);

		if (!text) {
			for (const finding of fileFindings) {
				diagnostics.push(this.makeDiagnostic(topOfFile, finding.message, finding));
			}
			return diagnostics;
		}

		const lineMap = new LineMap(text);
		const byIdentifier = new Map<string, SyntaxCheckFinding[]>();
		const unlocatable: SyntaxCheckFinding[] = [];

		for (const finding of fileFindings) {
			const identifier = extractQuotedIdentifier(finding.message);
			if (identifier) {
				let group = byIdentifier.get(identifier);
				if (!group) {
					group = [];
					byIdentifier.set(identifier, group);
				}
				group.push(finding);
			} else {
				unlocatable.push(finding);
			}
		}

		for (const [identifier, group] of byIdentifier) {
			const offsets = findIdentifierOffsets(text, identifier);
			const located = Math.min(offsets.length, group.length);
			for (let i = 0; i < located; i++) {
				const start = lineMap.positionAt(offsets[i]);
				const range = new vscode.Range(
					start.line,
					start.character,
					start.line,
					start.character + identifier.length
				);
				diagnostics.push(this.makeDiagnostic(range, group[i].message, group[i]));
			}
			for (let i = located; i < group.length; i++) {
				diagnostics.push(this.makeDiagnostic(topOfFile, group[i].message, group[i]));
			}
		}

		for (const finding of unlocatable) {
			diagnostics.push(this.makeDiagnostic(topOfFile, finding.message, finding));
		}

		return diagnostics;
	}

	private makeDiagnostic(
		range: vscode.Range,
		message: string,
		finding: SyntaxCheckFinding
	): vscode.Diagnostic {
		const diagnostic = new vscode.Diagnostic(
			range,
			message,
			toDiagnosticSeverity(finding.severity)
		);
		diagnostic.source = DIAGNOSTIC_SOURCE;
		diagnostic.code = finding.metadataPath;
		return diagnostic;
	}

	/** Очищает диагностику синтаксического контроля. */
	public clear(): void {
		this.collection.clear();
	}

	public dispose(): void {
		for (const listener of this.reconfigurableListeners.splice(0)) {
			listener.dispose();
		}
		for (const disposable of this.disposables.splice(0)) {
			disposable.dispose();
		}
	}
}

async function resolveTarget(
	metadataPath: string,
	targetIndex: MetadataTargetIndex | undefined,
	getRoots: () => Promise<SourceRoot[]>,
	fallbackUri: vscode.Uri
): Promise<ResolvedTarget> {
	if (targetIndex) {
		const fastHit = await resolveMetadataFromIndex(metadataPath, targetIndex);
		if (fastHit) {
			return { uri: vscode.Uri.file(fastHit), resolved: true };
		}
	}

	const roots = await getRoots();
	const abs = await resolveMetadataInRoots(metadataPath, roots);
	return abs ? { uri: vscode.Uri.file(abs), resolved: true } : { uri: fallbackUri, resolved: false };
}

async function sourceRoots(root: string): Promise<SourceRoot[]> {
	try {
		const layout = await resolveProjectLayout(root);
		return [
			...(layout.configuration ? [layout.configuration] : []),
			...layout.extensions,
			...layout.testExtensions,
			...layout.others,
		];
	} catch {
		return [];
	}
}

async function resolveFallbackUri(
	root: string,
	snapshot: CompactCatalogSnapshot | undefined,
	getRoots: () => Promise<SourceRoot[]>
): Promise<vscode.Uri> {
	const mainSource = snapshot?.sources.find((source) => source.kind === 'main');
	if (mainSource?.configurationXmlRelativePath) {
		const candidate = path.resolve(snapshot!.projectRoot, mainSource.configurationXmlRelativePath);
		if (await fileExists(candidate)) {
			return vscode.Uri.file(candidate);
		}
	}

	const roots = await getRoots();
	const configuration = roots.find((source) => !source.isExtension);
	const cfRoot = configuration?.dir ?? path.join(root, CONVENTIONAL_PATHS.cf);
	for (const descriptor of ['Configuration.xml', path.join('Configuration', 'Configuration.mdo')]) {
		const candidate = path.join(cfRoot, descriptor);
		if (await fileExists(candidate)) {
			return vscode.Uri.file(candidate);
		}
	}
	return vscode.Uri.file(path.join(root, BASE_DOTENV_FILE));
}

function buildWatchPattern(root: string, junitAbs: string): vscode.RelativePattern {
	const rel = path.relative(root, junitAbs);
	if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
		return new vscode.RelativePattern(root, rel.split(path.sep).join('/'));
	}
	return new vscode.RelativePattern(vscode.Uri.file(path.dirname(junitAbs)), path.basename(junitAbs));
}

async function fileExists(absPath: string): Promise<boolean> {
	try {
		await fs.access(absPath);
		return true;
	} catch {
		return false;
	}
}

function toDiagnosticSeverity(severity: SyntaxCheckSeverity): vscode.DiagnosticSeverity {
	return severity === 'warning'
		? vscode.DiagnosticSeverity.Warning
		: vscode.DiagnosticSeverity.Error;
}

/**
 * Регистрирует диагностику синтаксического контроля, EDT-проверки BSL/MDO и команды управления.
 */
export function registerDiagnosticsFeature(): vscode.Disposable[] {
	const runtime = ProjectRuntimeContext.getInstance();
	const syntaxDiagnostics = new SyntaxCheckDiagnostics(runtime);
	const bslEdtDiagnostics = new BslEdtDiagnostics();

	return [
		syntaxDiagnostics,
		bslEdtDiagnostics,
		vscode.commands.registerCommand('1c-agy-tools.syntaxCheck.refresh', () =>
			syntaxDiagnostics.refresh()
		),
		vscode.commands.registerCommand('1c-agy-tools.syntaxCheck.clear', () =>
			syntaxDiagnostics.clear()
		),
	];
}
