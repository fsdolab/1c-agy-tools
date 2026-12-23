/**
 * Команды стандартного интерфейса OData: запросы к данным через REST HTTP API 1С.
 *
 * Запрос идёт в публикацию автономного сервера проекта либо в свою публикацию
 * по адресу из параметра url, учётная запись берётся из профиля запуска / `.env`.
 *
 * @module odataCommands
 */

import * as vscode from 'vscode';
import { BaseCommand } from './baseCommand';
import { isAgentOptions } from '../shared/agentGate';
import { logger } from '../shared/logger';
import { currentRoot } from '../shared/workspaceProjects';
import { resolveODataEndpoint } from '../shared/odataEndpoint';
import { callOData, type ODataOutcome } from '../features/odata/odataClient';
import { assertSafeODataTarget } from '../features/odata/odataMetadataParser';
import { openODataStudioPanel } from '../features/odata/odataStudioPanel';
import { parseODataMethod, serviceRootFromUrl, ODATA_METHODS, type ODataQueryOptions } from '../features/odata/odataRequest';
import { maskSecrets } from '../features/repoSync/repoSyncCore';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/commandExecutionTypes';

const log = logger.scope('odata');

/** Идентификатор команды запроса к OData. */
export const ODATA_QUERY_COMMAND = '1c-agy-tools.odata.query';

/** Идентификатор команды открытия Studio-панели OData. */
export const ODATA_OPEN_CONSOLE_COMMAND = '1c-agy-tools.odata.openConsole';

function optionalString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function optionalCount(value: unknown): number | undefined {
	const number = typeof value === 'string' ? Number(value) : value;
	return typeof number === 'number' && Number.isInteger(number) && number >= 0 ? number : undefined;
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

/**
 * Команды стандартного интерфейса OData.
 */
export class ODataCommands extends BaseCommand {
	private readonly context?: vscode.ExtensionContext;

	constructor(context?: unknown) {
		super();
		if (context && typeof context === 'object' && 'secrets' in context && 'workspaceState' in context) {
			this.context = context as vscode.ExtensionContext;
		}
	}

	/**
	 * Открывает Studio-панель «OData Studio Console».
	 */
	async openConsole(): Promise<void> {
		await openODataStudioPanel(this.context);
	}

	/**
	 * Запрос к стандартному интерфейсу OData.
	 */
	async query(opts?: CommandExecutionOptions): Promise<StructuredCommandResult | void> {
		if (!isAgentOptions(opts)) {
			return this.queryInteractive();
		}
		const resource = optionalString(opts?.resource);
		if (!resource) {
			return this.executionError(
				'Укажите resource: набор (Catalog_Номенклатура), элемент (Catalog_Номенклатура(guid\'…\')) или $metadata.'
			);
		}
		const method = parseODataMethod(opts?.method);
		if (!method) {
			return this.executionError(`Метод ${String(opts?.method)} не поддерживается: ${ODATA_METHODS.join(', ')}.`);
		}
		const options: ODataQueryOptions = {
			filter: optionalString(opts?.filter),
			select: optionalString(opts?.select),
			expand: optionalString(opts?.expand),
			orderby: optionalString(opts?.orderby),
			top: optionalCount(opts?.top),
			skip: optionalCount(opts?.skip),
		};
		return this.runQuery({
			method,
			resource,
			options,
			body: opts?.body,
			url: optionalString(opts?.url),
			projectPath: optionalString(opts?.projectPath),
		});
	}

	/**
	 * Выполняет запрос: адрес из url или автономного сервера, учётная запись из профиля/проекта.
	 */
	private async runQuery(request: {
		method: NonNullable<ReturnType<typeof parseODataMethod>>;
		resource: string;
		options?: ODataQueryOptions;
		body?: unknown;
		url?: string;
		projectPath?: string;
	}): Promise<StructuredCommandResult> {
		const workspaceRoot = request.projectPath ?? currentRoot() ?? this.runtime.getWorkspaceRoot();
		let serviceRoot: string;
		if (request.url) {
			try {
				assertSafeODataTarget(request.url, workspaceRoot);
				serviceRoot = serviceRootFromUrl(request.url);
				assertSafeODataTarget(serviceRoot, workspaceRoot);
			} catch (error) {
				return this.executionError((error as Error).message);
			}
		} else {
			const endpoint = resolveODataEndpoint(workspaceRoot);
			if ('problem' in endpoint) {
				return this.executionError(endpoint.problem);
			}
			serviceRoot = endpoint.serviceRoot;
			try {
				assertSafeODataTarget(serviceRoot, workspaceRoot);
			} catch (error) {
				return this.executionError((error as Error).message);
			}
		}

		let credentials: { user: string; password: string };
		try {
			credentials = await this.runtime.getIbCredentials(workspaceRoot);
		} catch (error) {
			return this.executionError((error as Error).message);
		}
		log.info(maskSecrets(`${request.method} ${serviceRoot}${request.resource}${credentials.user ? `, пользователь ${credentials.user}` : ''}`, [credentials.password]));
		const outcome = await callOData(
			{ serviceRoot, method: request.method, resource: request.resource, options: request.options, body: request.body, credentials },
			(url, init) => fetch(url, init)
		);
		if (!outcome.success) {
			log.warn(maskSecrets(outcome.error ?? outcome.summary, [credentials.password]));
		}
		return outcomeToResult(outcome);
	}

	/**
	 * Запрос из палитры: чтение ресурса и показ ответа в редакторе.
	 */
	private async queryInteractive(): Promise<void> {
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
			() => this.runQuery({ method: 'GET', resource: resource.trim() })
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
}
