/**
 * Чистый Node-движок пайплайнов: модель графа, чтение/запись `.agt/pipelines.json`,
 * типовые шаблоны, события хода прогона и детерминированный обход графа.
 *
 * Не импортирует `vscode` и не использует синхронных операций ФС (`*Sync`).
 *
 * @module shared/pipelines/pipelineEngine
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { AGT_PIPELINES_REL_PATH, PIPELINES_SCHEMA, projectStatePath } from '../projectStateDir';
import type { LaunchSelection } from '../runtime/executionContracts';

function warnLog(message: string): void {
	try {
		const mod = require('../runtime/structuredLogger') as {
			logger?: { scope(name: string): { warn(msg: string): void } };
		};
		mod.logger?.scope('pipelines').warn(message);
	} catch {
		// Pure Node environment without vscode
	}
}

const DEFAULT_PROFILE_ID = 'default';
const TEMPLATES_REL_PATH = 'resources/templates/pipelines.template.json';
const ERROR_MARKERS = [/^КРИТИЧНАЯОШИБКА/i, /^ОШИБКА/i, /^ERROR/i, /^FATAL/i];

/** Профиль или окружение шага: как выбрано в редакторе в момент шага. */
export const EDITOR_SELECTION = '@editor';

/** Текущая версия формата `.agt/pipelines.json`. */
export const PIPELINES_FILE_VERSION = 2;

/** Путь файла пайплайнов относительно корня проекта. */
export const PIPELINES_FILE_REL_PATH = AGT_PIPELINES_REL_PATH;

/** Префикс идентификаторов типовых цепочек из поставки расширения. */
export const PIPELINE_TEMPLATE_ID_PREFIX = 'template-';

/** Что делает узел графа. */
export type PipelineNodeType = 'command' | 'shell' | 'confirm';

/** Узел графа пайплайна. */
export interface PipelineNode {
	id: string;
	type: PipelineNodeType;
	name?: string;
	command?: string;
	options?: Record<string, unknown>;
	script?: string;
	/** @deprecated Оставлено для обратной совместимости при чтении старых файлов. */
	profile?: string;
	environment?: string | null;
	message?: string;
	timeout?: number;
	retry?: number;
	enabled?: boolean;
	join?: 'all';
	x?: number;
	y?: number;
}

/** Условие перехода между узлами. */
export type PipelineEdgeCondition = 'success' | 'error' | 'always';

/** Связь между узлами графа. */
export interface PipelineEdge {
	from: string;
	to: string;
	on?: PipelineEdgeCondition;
}

/** Пайплайн: граф шагов и переходов. */
export interface Pipeline {
	id: string;
	name: string;
	description?: string;
	params?: Record<string, string>;
	profile?: string;
	environment?: string | null;
	nodes: PipelineNode[];
	edges: PipelineEdge[];
}

/** Содержимое `.agt/pipelines.json`. */
export interface PipelinesFile {
	version?: number;
	pipelines: Pipeline[];
}

/** Результат объединения шаблонов с цепочками проекта. */
export interface TemplateMergeResult {
	pipelines: Pipeline[];
	added: string[];
	updated: string[];
}

/** Чем закончился шаг графа. */
export type NodeStatus = 'ok' | 'failed' | 'skipped' | 'notRun';

/** Результат одного узла в отчёте прогона. */
export interface NodeOutcome {
	number: number;
	nodeId: string;
	label: string;
	status: NodeStatus;
	message?: string;
	exitCode?: number;
	attempts?: number;
	durationMs: number;
}

/** Итог прогона графа пайплайна. */
export interface PipelineRunResult {
	pipelineId: string;
	pipelineName: string;
	success: boolean;
	nodes: NodeOutcome[];
	durationMs: number;
	cancelled: boolean;
}

/** Что вернул исполнитель действия узла. */
export interface NodeExecutionResult {
	success: boolean;
	exitCode?: number;
	message?: string;
}

/** Исполнитель действия одного узла. */
export type NodeExecutor = (node: PipelineNode) => Promise<NodeExecutionResult>;

/** Наблюдатель хода прогона. */
export interface PipelineObserver {
	onNodeStart?: (node: PipelineNode, number: number) => void;
	onNodeRetry?: (node: PipelineNode, attempt: number) => void;
	onNodeFinish?: (outcome: NodeOutcome) => void;
	isCancelled?: () => boolean;
}

/** Событие хода выполнения пайплайна. */
export type PipelineRunEvent =
	| { kind: 'start'; pipelineId: string }
	| { kind: 'nodeStart'; pipelineId: string; nodeId: string; number: number }
	| { kind: 'nodeFinish'; pipelineId: string; outcome: NodeOutcome }
	| {
			kind: 'finish';
			pipelineId: string;
			success: boolean;
			cancelled: boolean;
			nodes: NodeOutcome[];
			durationMs: number;
	  };

/** Подписчик на события прогона пайплайна. */
export type PipelineRunListener = (event: PipelineRunEvent) => void;

/** Подписка на события прогона с интерфейсом освобождения. */
export interface PipelineEventSubscription {
	dispose(): void;
}

const runListeners = new Set<PipelineRunListener>();

/** Подписывает слушателя на события хода прогона пайплайна. */
export function onPipelineRunEvent(listener: PipelineRunListener): PipelineEventSubscription {
	runListeners.add(listener);
	return {
		dispose(): void {
			runListeners.delete(listener);
		},
	};
}

/** Рассылает событие хода прогона всем активным подписчикам. */
export function emitPipelineRunEvent(event: PipelineRunEvent): void {
	for (const listener of [...runListeners]) {
		listener(event);
	}
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function finiteNumber(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseEnvironmentField(value: unknown): string | null | undefined {
	return value === null ? null : nonEmptyString(value);
}

function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function sanitizeNode(raw: unknown, index: number): PipelineNode | undefined {
	if (!isPlainRecord(raw)) {
		return undefined;
	}
	const command = nonEmptyString(raw.command);
	const script = nonEmptyString(raw.script);
	const rawType = nonEmptyString(raw.type);
	const type: PipelineNodeType =
		rawType === 'shell' || rawType === 'confirm' || rawType === 'command'
			? rawType
			: script !== undefined
				? 'shell'
				: 'command';

	const node: PipelineNode = { id: nonEmptyString(raw.id) ?? `n${index + 1}`, type };
	const name = nonEmptyString(raw.name);
	if (name !== undefined) {
		node.name = name;
	}
	if (type === 'command') {
		node.command = command ?? '';
		if (isPlainRecord(raw.options) && Object.keys(raw.options).length > 0) {
			node.options = raw.options;
		}
	}
	if (type === 'shell') {
		node.script = script ?? '';
	}
	const profile = nonEmptyString(raw.profile);
	if (profile !== undefined) {
		node.profile = profile;
	}
	const environment = parseEnvironmentField(raw.environment);
	if (environment !== undefined) {
		node.environment = environment;
	}
	const timeout = finiteNumber(raw.timeout);
	if (timeout !== undefined && timeout > 0) {
		node.timeout = timeout;
	}
	const retry = finiteNumber(raw.retry);
	if (retry !== undefined && retry > 0) {
		node.retry = Math.floor(retry);
	}
	if (type === 'confirm') {
		node.message = nonEmptyString(raw.message) ?? 'Продолжить выполнение пайплайна?';
	}
	if (raw.enabled === false) {
		node.enabled = false;
	}
	if (raw.join === 'all') {
		node.join = 'all';
	}
	const x = finiteNumber(raw.x);
	const y = finiteNumber(raw.y);
	if (x !== undefined) {
		node.x = x;
	}
	if (y !== undefined) {
		node.y = y;
	}
	return node;
}

function sanitizeEdge(raw: unknown, validNodeIds: Set<string>): PipelineEdge | undefined {
	if (!isPlainRecord(raw)) {
		return undefined;
	}
	const from = nonEmptyString(raw.from);
	const to = nonEmptyString(raw.to);
	if (from === undefined || to === undefined || from === to) {
		return undefined;
	}
	if (!validNodeIds.has(from) || !validNodeIds.has(to)) {
		return undefined;
	}
	const edge: PipelineEdge = { from, to };
	if (raw.on === 'error' || raw.on === 'always') {
		edge.on = raw.on;
	}
	return edge;
}

function sanitizePipeline(raw: unknown, index: number): Pipeline | undefined {
	if (!isPlainRecord(raw)) {
		return undefined;
	}
	const id = nonEmptyString(raw.id) ?? `pipeline-${index + 1}`;
	const name = nonEmptyString(raw.name) ?? id;

	const nodes: PipelineNode[] = [];
	const seenNodeIds = new Set<string>();
	const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : [];
	for (const [nodeIdx, rawNode] of rawNodes.entries()) {
		const parsedNode = sanitizeNode(rawNode, nodeIdx);
		if (!parsedNode) {
			continue;
		}
		let nodeId = parsedNode.id;
		let suffix = 2;
		while (seenNodeIds.has(nodeId)) {
			nodeId = `${parsedNode.id}-${suffix}`;
			suffix += 1;
		}
		seenNodeIds.add(nodeId);
		nodes.push({ ...parsedNode, id: nodeId });
	}

	const edges: PipelineEdge[] = [];
	const seenEdges = new Set<string>();
	for (const rawEdge of Array.isArray(raw.edges) ? raw.edges : []) {
		const parsedEdge = sanitizeEdge(rawEdge, seenNodeIds);
		if (!parsedEdge) {
			continue;
		}
		const edgeKey = `${parsedEdge.from}>${parsedEdge.to}:${parsedEdge.on ?? 'success'}`;
		if (seenEdges.has(edgeKey)) {
			continue;
		}
		seenEdges.add(edgeKey);
		edges.push(parsedEdge);
	}

	const pipeline: Pipeline = { id, name, nodes, edges };
	const description = nonEmptyString(raw.description);
	if (description !== undefined) {
		pipeline.description = description;
	}
	if (isPlainRecord(raw.params)) {
		const params: Record<string, string> = {};
		for (const [key, value] of Object.entries(raw.params)) {
			if (key.trim() !== '' && (typeof value === 'string' || typeof value === 'number')) {
				params[key.trim()] = String(value);
			}
		}
		if (Object.keys(params).length > 0) {
			pipeline.params = params;
		}
	}
	const profile = nonEmptyString(raw.profile);
	if (profile !== undefined) {
		pipeline.profile = profile;
	}
	const environment = parseEnvironmentField(raw.environment);
	if (environment !== undefined) {
		pipeline.environment = environment;
	}
	return pipeline;
}

/**
 * Разбирает содержимое файла пайплайнов, отбрасывая некорректные элементы
 * и разводя повторяющиеся идентификаторы.
 */
export function normalizePipelines(raw: unknown): Pipeline[] {
	const list = isPlainRecord(raw) && Array.isArray(raw.pipelines) ? raw.pipelines : [];
	const result: Pipeline[] = [];
	const usedIds = new Set<string>();
	for (const [index, entry] of list.entries()) {
		const pipeline = sanitizePipeline(entry, index);
		if (!pipeline) {
			continue;
		}
		let id = pipeline.id;
		let suffix = 2;
		while (usedIds.has(id)) {
			id = `${pipeline.id}-${suffix}`;
			suffix += 1;
		}
		usedIds.add(id);
		result.push({ ...pipeline, id });
	}
	return result;
}

/** Начальные узлы пайплайна (без входящих рёбер). */
export function startNodes(pipeline: Pipeline): PipelineNode[] {
	const targets = new Set(pipeline.edges.map((edge) => edge.to));
	return pipeline.nodes.filter((node) => !targets.has(node.id));
}

/** Профиль и окружение запуска конкретного шага. */
export function nodeLaunchSelection(
	pipeline: Pipeline,
	node: PipelineNode,
	run: LaunchSelection = {}
): LaunchSelection {
	const profile = node.profile ?? pipeline.profile;
	const environment = node.environment !== undefined ? node.environment : pipeline.environment;
	const selection: LaunchSelection = { ...run };
	if (profile !== undefined && profile !== EDITOR_SELECTION) {
		selection.profile = profile;
	}
	if (environment !== undefined && environment !== EDITOR_SELECTION) {
		selection.environment = environment;
	}
	return selection;
}

/** Определяет, берёт ли хотя бы один активный шаг профиль или окружение из редактора. */
export function editorLaunchUse(pipeline: Pipeline): { profile: boolean; environment: boolean } {
	const activeNodes = pipeline.nodes.filter((node) => node.enabled !== false);
	return {
		profile: activeNodes.some(
			(node) => node.type === 'command' && nodeLaunchSelection(pipeline, node).profile === undefined
		),
		environment: activeNodes.some(
			(node) => node.type !== 'confirm' && nodeLaunchSelection(pipeline, node).environment === undefined
		),
	};
}

/** Проверяет ссылки на отсутствующие профили и окружения. */
export function missingLaunchReferences(
	pipeline: Pipeline,
	profiles: readonly string[],
	environments: readonly string[]
): string[] {
	const missingProfiles = new Set<string>();
	const missingEnvironments = new Set<string>();
	for (const holder of [pipeline, ...pipeline.nodes.filter((node) => node.enabled !== false)]) {
		const { profile, environment } = holder;
		if (
			profile !== undefined &&
			profile !== EDITOR_SELECTION &&
			profile !== DEFAULT_PROFILE_ID &&
			!profiles.includes(profile)
		) {
			missingProfiles.add(profile);
		}
		if (typeof environment === 'string' && environment !== EDITOR_SELECTION && !environments.includes(environment)) {
			missingEnvironments.add(environment);
		}
	}
	return [
		...[...missingProfiles].map((id) => `профиля «${id}» нет в проекте`),
		...[...missingEnvironments].map((id) => `окружения «${id}» нет в проекте`),
	];
}

/** Подпись узла для дерева, полотна и текстового отчёта. */
export function nodeLabel(
	node: PipelineNode,
	titleForCommand?: (commandId: string) => string | undefined
): string {
	if (node.name !== undefined) {
		return node.name;
	}
	if (node.type === 'shell') {
		return node.script ?? 'Команда оболочки';
	}
	if (node.type === 'confirm') {
		return node.message ?? 'Подтверждение';
	}
	return (node.command !== undefined ? titleForCommand?.(node.command) : undefined) ?? node.command ?? 'Команда';
}

/** Склонение слова «шаг» по количеству. */
export function stepsWord(count: number): string {
	const mod100 = count % 100;
	if (mod100 >= 11 && mod100 <= 14) {
		return 'шагов';
	}
	switch (count % 10) {
		case 1:
			return 'шаг';
		case 2:
		case 3:
		case 4:
			return 'шага';
		default:
			return 'шагов';
	}
}

/** Подставляет значения `{{имя}}` из параметров пайплайна. */
export function applyParams(text: string, params?: Record<string, string>): string {
	if (!params || text === '') {
		return text;
	}
	return text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (match, name: string) =>
		Object.prototype.hasOwnProperty.call(params, name) ? params[name] : match
	);
}

/** Возвращает копию узла с подставленными параметрами пайплайна. */
export function resolveNodeParams(node: PipelineNode, params?: Record<string, string>): PipelineNode {
	if (!params) {
		return node;
	}
	const copy: PipelineNode = { ...node };
	if (copy.script !== undefined) {
		copy.script = applyParams(copy.script, params);
	}
	if (copy.message !== undefined) {
		copy.message = applyParams(copy.message, params);
	}
	if (copy.options !== undefined) {
		copy.options = Object.fromEntries(
			Object.entries(copy.options).map(([key, value]) => [
				key,
				typeof value === 'string' ? applyParams(value, params) : value,
			])
		);
	}
	return copy;
}

/** Полный путь к `.agt/pipelines.json` проекта. */
export function pipelinesFilePath(workspaceRoot: string): string {
	return projectStatePath(workspaceRoot, 'pipelines.json');
}

/** Читает пайплайны проекта с диска. */
export async function readPipelines(workspaceRoot: string): Promise<Pipeline[]> {
	try {
		const rawText = await fs.readFile(pipelinesFilePath(workspaceRoot), 'utf8');
		return normalizePipelines(JSON.parse(stripBom(rawText)));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			warnLog(
				`Не удалось прочитать ${PIPELINES_FILE_REL_PATH}: ${error instanceof Error ? error.message : String(error)}`
			);
		}
		return [];
	}
}

/** Записывает пайплайны проекта в `.agt/pipelines.json`. */
export async function writePipelines(workspaceRoot: string, pipelines: Pipeline[]): Promise<void> {
	const target = pipelinesFilePath(workspaceRoot);
	await fs.mkdir(path.dirname(target), { recursive: true });
	await fs.writeFile(target, serializePipelines(pipelines), 'utf8');
}

function cleanEmptyActionFields(node: PipelineNode): PipelineNode {
	const copy = { ...node };
	if (copy.command === '') {
		delete copy.command;
	}
	if ((copy.script ?? '').trim() === '') {
		delete copy.script;
	}
	return copy;
}

/** Сериализует пайплайны в форматированный JSON со ссылкой на JSON-схему. */
export function serializePipelines(pipelines: Pipeline[]): string {
	const doc: PipelinesFile & { $schema: string } = {
		$schema: PIPELINES_SCHEMA,
		version: PIPELINES_FILE_VERSION,
		pipelines: pipelines.map((pipeline) => ({
			...pipeline,
			nodes: pipeline.nodes.map(cleanEmptyActionFields),
		})),
	};
	return `${JSON.stringify(doc, null, 4)}\n`;
}

/** Читает встроенные шаблоны цепочек из каталога расширения. */
export async function readPipelineTemplates(extensionPath: string): Promise<Pipeline[]> {
	const templateFile = path.join(extensionPath, ...TEMPLATES_REL_PATH.split('/'));
	try {
		const text = await fs.readFile(templateFile, 'utf8');
		return normalizePipelines(JSON.parse(stripBom(text)));
	} catch (error) {
		warnLog(`Не удалось прочитать типовые пайплайны: ${error instanceof Error ? error.message : String(error)}`);
		return [];
	}
}

/** Объединяет выбранные шаблоны с текущими цепочками проекта по идентификатору. */
export function mergePipelineTemplates(
	existing: readonly Pipeline[],
	templates: readonly Pipeline[]
): TemplateMergeResult {
	const pipelines = [...existing];
	const added: string[] = [];
	const updated: string[] = [];

	for (const template of templates) {
		const idx = pipelines.findIndex((item) => item.id === template.id);
		if (idx < 0) {
			pipelines.push(template);
			added.push(template.id);
		} else {
			pipelines[idx] = template;
			updated.push(template.id);
		}
	}

	return { pipelines, added, updated };
}

/** Формирует человекочитаемую сводку установки типовых шаблонов. */
export function mergeSummary(result: TemplateMergeResult, byId: ReadonlyMap<string, string>): string {
	const formatNames = (ids: readonly string[]): string => ids.map((id) => byId.get(id) ?? id).join(', ');
	if (result.updated.length === 0) {
		return `Добавлены цепочки: ${formatNames(result.added)}`;
	}
	if (result.added.length === 0) {
		return `Обновлены цепочки: ${formatNames(result.updated)}`;
	}
	return `Добавлены цепочки: ${formatNames(result.added)}; обновлены: ${formatNames(result.updated)}`;
}

function edgeOn(edge: PipelineEdge): PipelineEdgeCondition {
	return edge.on ?? 'success';
}

/** Детерминированный топологический прогон графа пайплайна. */
export async function runPipeline(
	pipeline: Pipeline,
	execute: NodeExecutor,
	observer: PipelineObserver = {},
	titleForCommand?: (commandId: string) => string | undefined
): Promise<PipelineRunResult> {
	const startedAt = Date.now();
	const outcomes: NodeOutcome[] = [];
	const completed = new Map<string, NodeStatus>();
	const activated = new Set(startNodes(pipeline).map((node) => node.id));
	const unreachableEdges = new Set<PipelineEdge>();
	let cancelled = false;
	let stepNumber = 0;

	const isEdgePending = (edge: PipelineEdge): boolean =>
		!unreachableEdges.has(edge) && !completed.has(edge.from);

	const markDeadSubgraphs = (): void => {
		let updated = true;
		while (updated) {
			updated = false;
			for (const node of pipeline.nodes) {
				if (completed.has(node.id) || activated.has(node.id)) {
					continue;
				}
				const incoming = pipeline.edges.filter((edge) => edge.to === node.id);
				if (incoming.length === 0 || incoming.some((edge) => !unreachableEdges.has(edge))) {
					continue;
				}
				for (const outgoing of pipeline.edges.filter((edge) => edge.from === node.id)) {
					if (!unreachableEdges.has(outgoing)) {
						unreachableEdges.add(outgoing);
						updated = true;
					}
				}
			}
		}
	};

	const isNodeReady = (node: PipelineNode): boolean => {
		if (completed.has(node.id) || !activated.has(node.id)) {
			return false;
		}
		if (node.join !== 'all') {
			return true;
		}
		return !pipeline.edges.some((edge) => edge.to === node.id && isEdgePending(edge));
	};

	const nextReadyNode = (): PipelineNode | undefined => pipeline.nodes.find((node) => isNodeReady(node));

	for (let current = nextReadyNode(); current !== undefined; current = nextReadyNode()) {
		if (observer.isCancelled?.() === true) {
			cancelled = true;
			break;
		}

		let outcome: NodeOutcome;
		if (current.enabled === false) {
			outcome = {
				number: 0,
				nodeId: current.id,
				label: nodeLabel(current, titleForCommand),
				status: 'skipped',
				message: 'узел выключен',
				durationMs: 0,
			};
		} else {
			stepNumber += 1;
			observer.onNodeStart?.(current, stepNumber);
			const nodeStart = Date.now();
			const maxAttempts = Math.max(1, (current.retry ?? 0) + 1);
			const preparedNode = resolveNodeParams(current, pipeline.params);
			let attempt = 0;
			let succeeded = false;
			let lastError: string | undefined;
			let lastCode: number | undefined;

			while (attempt < maxAttempts && !succeeded) {
				attempt += 1;
				try {
					const execRes = await execute(preparedNode);
					succeeded = execRes.success;
					lastError = execRes.message;
					lastCode = execRes.exitCode;
				} catch (error) {
					succeeded = false;
					lastError = error instanceof Error ? error.message : String(error);
					lastCode = undefined;
				}
				if (!succeeded && attempt < maxAttempts) {
					observer.onNodeRetry?.(current, attempt);
				}
			}

			outcome = {
				number: stepNumber,
				nodeId: current.id,
				label: nodeLabel(current, titleForCommand),
				status: succeeded ? 'ok' : 'failed',
				message: succeeded ? undefined : lastError,
				exitCode: lastCode,
				attempts: attempt > 1 ? attempt : undefined,
				durationMs: Date.now() - nodeStart,
			};
		}

		completed.set(current.id, outcome.status);
		outcomes.push(outcome);
		if (outcome.status !== 'skipped') {
			observer.onNodeFinish?.(outcome);
		}

		const outcomeBranch = outcome.status === 'failed' ? 'error' : 'success';
		for (const edge of pipeline.edges.filter((item) => item.from === current.id)) {
			const condition = edgeOn(edge);
			if (condition === 'always' || condition === outcomeBranch) {
				activated.add(edge.to);
			} else {
				unreachableEdges.add(edge);
			}
		}
		markDeadSubgraphs();
	}

	for (const node of pipeline.nodes) {
		if (!completed.has(node.id)) {
			outcomes.push({
				number: 0,
				nodeId: node.id,
				label: nodeLabel(node, titleForCommand),
				status: 'notRun',
				durationMs: 0,
			});
		}
	}

	const executed = outcomes.filter((item) => item.status === 'ok' || item.status === 'failed');
	return {
		pipelineId: pipeline.id,
		pipelineName: pipeline.name,
		success: !cancelled && executed.length > 0 && executed.every((item) => item.status === 'ok'),
		nodes: outcomes,
		durationMs: Date.now() - startedAt,
		cancelled,
	};
}

/** Проверяет граф на структурные ошибки до запуска. */
export function validatePipeline(pipeline: Pipeline): string[] {
	const problems: string[] = [];
	if (pipeline.nodes.length === 0) {
		problems.push('в пайплайне нет ни одного шага');
		return problems;
	}
	const entryNodes = startNodes(pipeline);
	if (entryNodes.length === 0) {
		problems.push('нет начального шага: каждый шаг имеет входящую связь');
	}

	const reachable = new Set(entryNodes.map((node) => node.id));
	let expanded = true;
	while (expanded) {
		expanded = false;
		for (const edge of pipeline.edges) {
			if (reachable.has(edge.from) && !reachable.has(edge.to)) {
				reachable.add(edge.to);
				expanded = true;
			}
		}
	}
	const unreachable = pipeline.nodes.filter((node) => !reachable.has(node.id));
	if (unreachable.length > 0) {
		problems.push(
			`шаги не выполнятся, до них нет пути: ${unreachable.map((node) => node.name ?? node.id).join(', ')}`
		);
	}

	const unconfigured = pipeline.nodes.filter(
		(node) =>
			node.enabled !== false &&
			((node.type === 'command' && (node.command ?? '') === '') ||
				(node.type === 'shell' && (node.script ?? '').trim() === ''))
	);
	if (unconfigured.length > 0) {
		problems.push(
			`у шагов не задано действие: ${unconfigured.map((node) => node.name ?? node.id).join(', ')}`
		);
	}
	return problems;
}

/** Обрезает длинный вывод шага с начала, оставляя хвост. */
export function stepOutputTail(output: string, limit: number): string | undefined {
	const trimmed = output.trim();
	if (trimmed === '') {
		return undefined;
	}
	return trimmed.length > limit ? `…\n${trimmed.slice(-limit)}` : trimmed;
}

/** Извлекает наиболее показательную строку ошибки из вывода шага. */
export function stepErrorLine(output: string, limit = 300): string | undefined {
	const lines = output
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== '');
	if (lines.length === 0) {
		return undefined;
	}
	for (const marker of ERROR_MARKERS) {
		const matched = lines.find((line) => marker.test(line));
		if (matched) {
			return matched.length > limit ? `${matched.slice(0, limit)}…` : matched;
		}
	}
	const first = lines[0];
	return first.length > limit ? `${first.slice(0, limit)}…` : first;
}

/** Формирует многострочную сводку прогона пайплайна. */
export function formatRunSummary(result: PipelineRunResult): string {
	const labels: Record<NodeStatus, string> = {
		ok: 'выполнен',
		failed: 'ошибка',
		skipped: 'пропущен',
		notRun: 'не выполнялся',
	};
	const lines = result.nodes
		.filter((item) => item.status !== 'notRun')
		.map((item) => {
			const suffix = item.message ? `: ${item.message}` : '';
			const prefix = item.number > 0 ? `${item.number}. ` : '';
			const retries = item.attempts ? ` (попыток: ${item.attempts})` : '';
			return `${prefix}${item.label} - ${labels[item.status]}${retries}${suffix}`;
		});
	const skipped = result.nodes.filter((item) => item.status === 'notRun');
	if (skipped.length > 0) {
		lines.push(`не выполнялись: ${skipped.map((item) => item.label).join(', ')}`);
	}
	const header = result.cancelled
		? `Пайплайн «${result.pipelineName}» отменён`
		: result.success
			? `Пайплайн «${result.pipelineName}» выполнен`
			: `Пайплайн «${result.pipelineName}» завершился с ошибкой`;
	return [header, ...lines].join('\n');
}
