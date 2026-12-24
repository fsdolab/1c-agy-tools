/**
 * Функциональные обработчики стандартного интерфейса OData (`0 *Sync(`).
 *
 * @module commands/odataHandlers
 */

import * as vscode from 'vscode';
import { callOData, type ODataOutcome } from '../features/odata/odataHttpEngine';
import { assertSafeODataTarget } from '../features/odata/odataMetadataParser';
import {
	ODATA_METHODS,
	type ODataQueryOptions,
	parseODataMethod,
	serviceRootFromUrl,
} from '../features/odata/odataQueryBuilder';
import { openODataStudioPanel } from '../features/odata/odataStudioPanel';
import { maskSecrets } from '../features/repoSync/repoSyncCore';
import { isExecutionOptions } from '../shared/pipelineCommandCatalog';
import { resolveODataEndpoint } from '../shared/runtime/conventions';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/runtime/executionContracts';
import { logger } from '../shared/runtime/structuredLogger';
import { currentRoot } from '../shared/workspace/activeProjectState';
import { commandError, createCommandContext } from './commandExecutor';

const log = logger.scope('odata');

/** Идентификатор команды запроса к OData. */
export const ODATA_QUERY_COMMAND = '1c-agy-tools.odata.query';

/** Идентификатор команды открытия Studio-панели OData. */
export const ODATA_OPEN_CONSOLE_COMMAND = '1c-agy-tools.odata.openConsole';

function optionalString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function optionalCount(value: unknown): number | undefined {
	const num = typeof value === 'string' ? Number(value) : value;
	return typeof num === 'number' && Number.isInteger(num) && num >= 0 ? num : undefined;
}

function outcomeToResult(outcome: ODataOutcome): StructuredCommandResult {
	return {
		success: outcome.success,
		exitCode: outcome.success ? 0 : 1,
		stdout: [outcome.summary, ...outcome.notes].join('\n'),
		stderr: outcome.error ?? '',
		data: outcome.data,
	};
}

async function runODataRequest(request: {
	method: NonNullable<ReturnType<typeof parseODataMethod>>;
	resource: string;
	options?: ODataQueryOptions;
	body?: unknown;
	url?: string;
	projectPath?: string;
}): Promise<StructuredCommandResult> {
	const ctx = createCommandContext();
	const workspaceRoot = request.projectPath ?? currentRoot() ?? ctx.runtime.getWorkspaceRoot();
	let serviceRoot: string;
	if (request.url) {
		try {
			assertSafeODataTarget(request.url, workspaceRoot);
			serviceRoot = serviceRootFromUrl(request.url);
			assertSafeODataTarget(serviceRoot, workspaceRoot);
		} catch (error) {
			return commandError((error as Error).message);
		}
	} else {
		const endpoint = resolveODataEndpoint(workspaceRoot);
		if ('problem' in endpoint) {
			return commandError(endpoint.problem);
		}
		serviceRoot = endpoint.serviceRoot;
		try {
			assertSafeODataTarget(serviceRoot, workspaceRoot);
		} catch (error) {
			return commandError((error as Error).message);
		}
	}

	let credentials: { user: string; password: string };
	try {
		credentials = await ctx.runtime.getIbCredentials(workspaceRoot);
	} catch (error) {
		return commandError((error as Error).message);
	}

	log.info(
		maskSecrets(
			`${request.method} ${serviceRoot}${request.resource}${credentials.user ? `, пользователь ${credentials.user}` : ''}`,
			[credentials.password]
		)
	);
	const outcome = await callOData({
		serviceRoot,
		method: request.method,
		resource: request.resource,
		options: request.options,
		body: request.body,
		credentials,
	});
	if (!outcome.success) {
		log.warn(maskSecrets(outcome.error ?? outcome.summary, [credentials.password]));
	}
	return outcomeToResult(outcome);
}

async function queryInteractive(): Promise<void> {
	const resource = await vscode.window.showInputBox({
		title: 'Запрос к OData',
		prompt: 'Ресурс относительно odata/standard.odata/: набор, элемент или $metadata. Выполняется GET.',
		placeHolder: 'Catalog_Номенклатура?$top=10',
		value: '$metadata',
		ignoreFocusOut: true,
	});
	if (!resource?.trim()) {
		return;
	}
	const result = await vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: 'Запрос к OData…' },
		() => runODataRequest({ method: 'GET', resource: resource.trim() })
	);
	if (!result.success) {
		void vscode.window.showErrorMessage(result.stderr);
		return;
	}
	const content = typeof result.data === 'string' ? result.data : JSON.stringify(result.data ?? null, null, 2);
	const language = typeof result.data === 'string' && result.data.trimStart().startsWith('<') ? 'xml' : 'json';
	const document = await vscode.workspace.openTextDocument({ content, language });
	await vscode.window.showTextDocument(document, { preview: false });
}

/** Открывает Studio-панель «OData Studio Console». */
export async function openODataConsole(extensionContext?: vscode.ExtensionContext): Promise<void> {
	await openODataStudioPanel(extensionContext);
}

/** Выполняет запрос к стандартному интерфейсу OData (интерактивно или программно). */
export async function executeODataQuery(opts?: CommandExecutionOptions): Promise<StructuredCommandResult | void> {
	if (!isExecutionOptions(opts)) {
		return queryInteractive();
	}
	const resource = optionalString(opts?.resource);
	if (!resource) {
		return commandError(
			"Укажите resource: набор (Catalog_Номенклатура), элемент (Catalog_Номенклатура(guid'…')) или $metadata."
		);
	}
	const method = parseODataMethod(opts?.method);
	if (!method) {
		return commandError(`Метод ${String(opts?.method)} не поддерживается: ${ODATA_METHODS.join(', ')}.`);
	}
	const options: ODataQueryOptions = {
		filter: optionalString(opts?.filter),
		select: optionalString(opts?.select),
		expand: optionalString(opts?.expand),
		orderby: optionalString(opts?.orderby),
		top: optionalCount(opts?.top),
		skip: optionalCount(opts?.skip),
	};
	return runODataRequest({
		method,
		resource,
		options,
		body: opts?.body,
		url: optionalString(opts?.url),
		projectPath: optionalString(opts?.projectPath),
	});
}
