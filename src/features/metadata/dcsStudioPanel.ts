/**
 * Studio-панель редактора схемы компоновки данных 1С (СКД / DCS, `0 sync_fs`).
 *
 * @module metadata/dcsStudioPanel
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	buildAgyEngineBadgeMeta,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
	type AgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import { logger } from '../../shared/runtime/structuredLogger';
import { registerFormPanel, revealOpenPanel, trackOpenPanel } from '../../shared/studio/studioPanelRegistry';
import { fillWebviewTemplate, loadWebviewTemplateWithFragments } from '../../shared/studio/webviewTemplate';
import { validateDcsExpression, validateDcsQuery } from './dcsExpressionValidator';
import {
	deleteDcsCalculatedFieldXml,
	deleteDcsDataSetFieldXml,
	deleteDcsDataSetLinkXml,
	deleteDcsDataSetXml,
	deleteDcsParameterXml,
	deleteDcsTotalFieldXml,
	detectDcsFormat,
	parseDcsXml,
	serializeDcsXml,
	setDcsDataSetQuery,
	upsertDcsCalculatedFieldXml,
	upsertDcsDataSetFieldXml,
	upsertDcsDataSetLinkXml,
	upsertDcsDataSetXml,
	upsertDcsParameterXml,
	upsertDcsTotalFieldXml,
	validateDcsSchema,
	type DcsCalculatedFieldDto,
	type DcsDataSetDto,
	type DcsDataSetFieldDto,
	type DcsDataSetLinkDto,
	type DcsParameterDto,
	type DcsSchemaDto,
	type DcsTotalFieldDto,
} from './edtDcsModel';
import { extractQueryParameters, extractQuerySelectedFields, QUERY_LANGUAGE_FUNCTIONS } from './edtQueryBuilder';
import {
	getQueryBuilderOpenMode,
	openQueryBuilderSession,
	wireQueryBuilderWebviewMessages,
} from './queryBuilderHost';

const log = logger.scope('metadata');

export interface DcsEditorInput {
	readonly templateXmlFsPath: string;
	readonly title: string;
	readonly cwd?: string;
	readonly schemaFlag?: string;
	readonly edtSrcRoot?: string;
}

interface DcsWebviewMessage {
	readonly type?: string;
	readonly schema?: DcsSchemaDto;
	readonly autoFillDataSetName?: string;
	readonly dirty?: boolean;
	readonly dataSetName?: string;
	readonly queryText?: string;
	readonly autoFillFields?: boolean;
	readonly dataSet?: DcsDataSetDto;
	readonly prevName?: string;
	readonly name?: string;
	readonly field?: DcsDataSetFieldDto | DcsCalculatedFieldDto;
	readonly prevDataPath?: string;
	readonly dataPath?: string;
	readonly link?: DcsDataSetLinkDto;
	readonly index?: number;
	readonly totalField?: DcsTotalFieldDto;
	readonly parameter?: DcsParameterDto;
	readonly isDcsMode?: boolean;
}

async function resolveEdtRoot(fsPath: string, cwd?: string): Promise<string | undefined> {
	const candidates: string[] = [];
	if (cwd) {
		candidates.push(cwd, path.join(cwd, 'src'));
	}
	let cursor = path.dirname(fsPath);
	for (let step = 0; step < 10; step += 1) {
		candidates.push(cursor);
		const up = path.dirname(cursor);
		if (up === cursor) {
			break;
		}
		cursor = up;
	}
	for (const dir of candidates) {
		try {
			await fs.access(path.join(dir, 'Configuration', 'Configuration.mdo'));
			return dir;
		} catch {
			// Проверяем следующий каталог
		}
	}
	return undefined;
}

function validateFullSchema(schema: DcsSchemaDto): { ok: boolean; errors: string[]; warnings: string[] } {
	const base = validateDcsSchema(schema);
	const errors = [...base.errors];
	const warnings = [...base.warnings];

	const inspectDataSets = (items: readonly DcsDataSetDto[]): void => {
		for (const ds of items) {
			if (ds.kind === 'DataSetQuery' && ds.query.trim()) {
				const check = validateDcsQuery(ds.query);
				if (!check.ok && check.error) {
					errors.push(`Набор «${ds.name || '?'}»: ${check.error}`);
				}
			} else if (ds.kind === 'DataSetUnion') {
				inspectDataSets(ds.items);
			}
		}
	};
	inspectDataSets(schema.dataSets);

	for (const cf of schema.calculatedFields) {
		if (cf.expression.trim()) {
			const check = validateDcsExpression(cf.expression);
			if (!check.ok && check.error) {
				errors.push(`Вычисляемое поле «${cf.dataPath || '?'}»: ${check.error}`);
			}
		}
	}
	for (const tf of schema.totalFields) {
		if (tf.expression.trim()) {
			const check = validateDcsExpression(tf.expression);
			if (!check.ok && check.error) {
				errors.push(`Ресурс «${tf.dataPath || '?'}»: ${check.error}`);
			}
		}
	}

	return { ok: errors.length === 0, errors, warnings };
}

function equalArrays(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
	const l = left ?? [];
	const r = right ?? [];
	if (l.length !== r.length) {
		return false;
	}
	for (let i = 0; i < l.length; i += 1) {
		if (l[i] !== r[i]) {
			return false;
		}
	}
	return true;
}

function equalRestriction(
	left: DcsDataSetFieldDto['useRestriction'],
	right: DcsDataSetFieldDto['useRestriction']
): boolean {
	return (
		Boolean(left?.field) === Boolean(right?.field) &&
		Boolean(left?.condition) === Boolean(right?.condition) &&
		Boolean(left?.group) === Boolean(right?.group) &&
		Boolean(left?.order) === Boolean(right?.order) &&
		(left !== undefined) === (right !== undefined)
	);
}

function equalLocals(
	left: readonly { readonly lang: string; readonly content: string }[] | undefined,
	right: readonly { readonly lang: string; readonly content: string }[] | undefined
): boolean {
	const l = left ?? [];
	const r = right ?? [];
	if (l.length !== r.length) {
		return false;
	}
	for (let i = 0; i < l.length; i += 1) {
		if (l[i].lang !== r[i].lang || l[i].content !== r[i].content) {
			return false;
		}
	}
	return true;
}

function equalField(left: DcsDataSetFieldDto, right: DcsDataSetFieldDto): boolean {
	return (
		(left.xsiType || 'DataSetFieldField') === (right.xsiType || 'DataSetFieldField') &&
		left.dataPath === right.dataPath &&
		left.field === right.field &&
		(left.title ?? '') === (right.title ?? '') &&
		(left.titleValue?.format ?? '') === (right.titleValue?.format ?? '') &&
		(left.titleValue?.text ?? '') === (right.titleValue?.text ?? '') &&
		equalLocals(left.titleValue?.localStrings, right.titleValue?.localStrings) &&
		equalRestriction(left.useRestriction, right.useRestriction) &&
		equalArrays(left.valueType, right.valueType) &&
		(left.roleXml ?? '') === (right.roleXml ?? '') &&
		(left.extraXml ?? '') === (right.extraXml ?? '')
	);
}

function equalLink(left: DcsDataSetLinkDto, right: DcsDataSetLinkDto): boolean {
	return (
		left.sourceDataSet === right.sourceDataSet &&
		left.destinationDataSet === right.destinationDataSet &&
		left.sourceExpression === right.sourceExpression &&
		left.destinationExpression === right.destinationExpression &&
		(left.parameter ?? '') === (right.parameter ?? '') &&
		Boolean(left.parameterListAllowed) === Boolean(right.parameterListAllowed) &&
		Boolean(left.required) === Boolean(right.required) &&
		(left.linkConditionExpression ?? '') === (right.linkConditionExpression ?? '') &&
		(left.startExpression ?? '') === (right.startExpression ?? '')
	);
}

function equalCalcField(left: DcsCalculatedFieldDto, right: DcsCalculatedFieldDto): boolean {
	return (
		left.dataPath === right.dataPath &&
		left.expression === right.expression &&
		(left.title ?? '') === (right.title ?? '') &&
		(left.presentationExpression ?? '') === (right.presentationExpression ?? '') &&
		equalArrays(left.valueType, right.valueType) &&
		equalRestriction(left.useRestriction, right.useRestriction) &&
		(left.extraXml ?? '') === (right.extraXml ?? '')
	);
}

function equalTotalField(left: DcsTotalFieldDto, right: DcsTotalFieldDto): boolean {
	return (
		left.dataPath === right.dataPath &&
		left.expression === right.expression &&
		equalArrays(left.groups, right.groups)
	);
}

function equalParam(left: DcsParameterDto, right: DcsParameterDto): boolean {
	return (
		left.name === right.name &&
		(left.title ?? '') === (right.title ?? '') &&
		equalArrays(left.valueType, right.valueType) &&
		equalArrays(left.values, right.values) &&
		(left.expression ?? '') === (right.expression ?? '') &&
		left.useRestriction === right.useRestriction &&
		left.valueListAllowed === right.valueListAllowed &&
		left.availableAsField === right.availableAsField &&
		left.denyIncompleteValues === right.denyIncompleteValues &&
		left.use === right.use &&
		(left.extraXml ?? '') === (right.extraXml ?? '')
	);
}

function patchDcsXml(baseXml: string, prev: DcsSchemaDto, next: DcsSchemaDto): string {
	if (!baseXml.includes('<DataCompositionSchema') && !baseXml.includes('<schema')) {
		return serializeDcsXml(next);
	}

	let xml = baseXml;

	const nextDsKeys = new Set(next.dataSets.map((item) => item.name.trim().toLowerCase()));
	for (const oldDs of prev.dataSets) {
		if (!nextDsKeys.has(oldDs.name.trim().toLowerCase())) {
			xml = deleteDcsDataSetXml(xml, oldDs.name);
		}
	}
	for (const newDs of next.dataSets) {
		const oldDs = prev.dataSets.find(
			(item) => item.name.trim().toLowerCase() === newDs.name.trim().toLowerCase()
		);
		if (!oldDs) {
			xml = upsertDcsDataSetXml(xml, newDs);
			continue;
		}
		if (
			oldDs.kind !== newDs.kind ||
			newDs.kind === 'DataSetUnion' ||
			newDs.kind === 'DataSetObject' ||
			(oldDs.kind === 'DataSetQuery' &&
				newDs.kind === 'DataSetQuery' &&
				((oldDs.dataSource ?? '') !== (newDs.dataSource ?? '') ||
					oldDs.autoFillFields !== newDs.autoFillFields))
		) {
			if (JSON.stringify(oldDs) !== JSON.stringify(newDs)) {
				xml = upsertDcsDataSetXml(xml, newDs, oldDs.name);
			}
			continue;
		}
		if (oldDs.kind === 'DataSetQuery' && newDs.kind === 'DataSetQuery') {
			if (oldDs.query !== newDs.query) {
				xml = setDcsDataSetQuery(xml, newDs.name, newDs.query);
			}
			const nextFieldKeys = new Set(newDs.fields.map((f) => f.dataPath.trim().toLowerCase()));
			for (const pf of oldDs.fields) {
				if (!nextFieldKeys.has(pf.dataPath.trim().toLowerCase())) {
					xml = deleteDcsDataSetFieldXml(xml, newDs.name, pf.dataPath);
				}
			}
			for (const nf of newDs.fields) {
				const pf = oldDs.fields.find(
					(f) => f.dataPath.trim().toLowerCase() === nf.dataPath.trim().toLowerCase()
				);
				if (!pf || !equalField(pf, nf)) {
					xml = upsertDcsDataSetFieldXml(xml, newDs.name, nf, pf?.dataPath);
				}
			}
		}
	}

	if (
		prev.dataSetLinks.length !== next.dataSetLinks.length ||
		prev.dataSetLinks.some((item, idx) => !equalLink(item, next.dataSetLinks[idx]))
	) {
		for (let i = prev.dataSetLinks.length - 1; i >= next.dataSetLinks.length; i -= 1) {
			xml = deleteDcsDataSetLinkXml(xml, i);
		}
		for (let i = 0; i < next.dataSetLinks.length; i += 1) {
			const oldLink = prev.dataSetLinks[i];
			const newLink = next.dataSetLinks[i];
			if (!oldLink || !equalLink(oldLink, newLink)) {
				xml = upsertDcsDataSetLinkXml(xml, newLink, oldLink ? i : undefined);
			}
		}
	}

	const nextCalcKeys = new Set(next.calculatedFields.map((c) => c.dataPath.trim().toLowerCase()));
	for (const oldCf of prev.calculatedFields) {
		if (!nextCalcKeys.has(oldCf.dataPath.trim().toLowerCase())) {
			xml = deleteDcsCalculatedFieldXml(xml, oldCf.dataPath);
		}
	}
	for (const newCf of next.calculatedFields) {
		const oldCf = prev.calculatedFields.find(
			(c) => c.dataPath.trim().toLowerCase() === newCf.dataPath.trim().toLowerCase()
		);
		if (!oldCf || !equalCalcField(oldCf, newCf)) {
			xml = upsertDcsCalculatedFieldXml(xml, newCf, oldCf?.dataPath);
		}
	}

	if (
		prev.totalFields.length !== next.totalFields.length ||
		prev.totalFields.some((item, idx) => !equalTotalField(item, next.totalFields[idx]))
	) {
		for (let i = prev.totalFields.length - 1; i >= next.totalFields.length; i -= 1) {
			xml = deleteDcsTotalFieldXml(xml, i);
		}
		for (let i = 0; i < next.totalFields.length; i += 1) {
			const oldTf = prev.totalFields[i];
			const newTf = next.totalFields[i];
			if (!oldTf || !equalTotalField(oldTf, newTf)) {
				xml = upsertDcsTotalFieldXml(xml, newTf, oldTf ? i : undefined);
			}
		}
	}

	const nextParamKeys = new Set(next.parameters.map((p) => p.name.trim().toLowerCase()));
	for (const oldP of prev.parameters) {
		if (!nextParamKeys.has(oldP.name.trim().toLowerCase())) {
			xml = deleteDcsParameterXml(xml, oldP.name);
		}
	}
	for (const newP of next.parameters) {
		const oldP = prev.parameters.find(
			(p) => p.name.trim().toLowerCase() === newP.name.trim().toLowerCase()
		);
		if (!oldP || !equalParam(oldP, newP)) {
			xml = upsertDcsParameterXml(xml, newP, oldP?.name);
		}
	}

	return xml;
}

/** Открывает Studio-редактор схемы компоновки данных (СКД / DCS). */
export async function openDcsEditorPanel(
	context: vscode.ExtensionContext,
	input: DcsEditorInput
): Promise<void> {
	if (revealOpenPanel('dcsEditor', input.templateXmlFsPath)) {
		return;
	}

	let rawContent: string;
	try {
		rawContent = await fs.readFile(input.templateXmlFsPath, 'utf8');
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		void vscode.window.showErrorMessage(`Схема компоновки не прочитана: ${msg}`);
		return;
	}

	const hasBom = rawContent.startsWith('\ufeff');
	let currentXml = hasBom ? rawContent.slice(1) : rawContent;
	const format = detectDcsFormat(input.templateXmlFsPath, rawContent);
	const t0 = performance.now();
	let currentSchema = parseDcsXml(currentXml, format);
	const parseMs = performance.now() - t0;
	const themeCfg = readAgyUiThemeConfig();
	const engineMeta = buildAgyEngineBadgeMeta({
		engine: 'native-edt',
		parseMs,
		label: 'Native DCS',
		details: [
			`Формат: ${format === 'edt-dcs' ? '1C:EDT Template.dcs' : 'Конфигуратор Template.xml'}`,
			`Наборов данных: ${currentSchema.dataSets.length}`,
			`Вычисляемых полей: ${currentSchema.calculatedFields.length}, параметров: ${currentSchema.parameters.length}`,
		],
	});
	const edtSrcRoot = input.edtSrcRoot ?? (await resolveEdtRoot(input.templateXmlFsPath, input.cwd));

	const webviewDir = vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview');
	const panel = vscode.window.createWebviewPanel(
		'1cDcsEditor',
		`СКД: ${input.title}`,
		vscode.ViewColumn.Active,
		{ enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [webviewDir] }
	);
	registerFormPanel(panel);
	trackOpenPanel('dcsEditor', input.templateXmlFsPath, panel);

	let disposed = false;
	let ready = false;
	let isDirty = false;
	const pendingQueue: unknown[] = [];

	const send = (payload: unknown): void => {
		if (disposed) {
			return;
		}
		if (!ready) {
			pendingQueue.push(payload);
			return;
		}
		void panel.webview.postMessage(payload);
	};

	const themeSub = onDidChangeAnyTheme((uiTheme) => {
		send({ type: 'agyThemeChanged', uiTheme });
	});
	panel.onDidDispose(() => {
		disposed = true;
		pendingQueue.length = 0;
		themeSub.dispose();
	});

	panel.webview.html = await renderDcsStudioHtml(
		panel.webview,
		context.extensionUri,
		input.title,
		themeCfg
	);

	async function saveXml(nextXml: string): Promise<{ ok: boolean; error?: string }> {
		try {
			const encoded = hasBom ? `\ufeff${nextXml}` : nextXml;
			await fs.writeFile(input.templateXmlFsPath, encoded, 'utf8');
			currentXml = nextXml;
			currentSchema = parseDcsXml(currentXml, format);
			return { ok: true };
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			log.error(`dcsStudioPanel saveXml: ${msg}`);
			return { ok: false, error: msg };
		}
	}

	async function commitXml(mutatedXml: string): Promise<void> {
		const res = await saveXml(mutatedXml);
		if (res.ok) {
			isDirty = false;
		}
		send({
			type: 'saved',
			ok: res.ok,
			error: res.error,
			schema: res.ok ? currentSchema : undefined,
		});
	}

	async function applyQbToDataSet(
		dsName: string,
		queryText: string,
		autoFillFields: boolean
	): Promise<void> {
		const selectedFields = autoFillFields ? extractQuerySelectedFields(queryText) : [];
		const extractedParams = autoFillFields ? extractQueryParameters(queryText) : [];
		let persisted = false;

		if (dsName && (disposed || !isDirty)) {
			const mutated = setDcsDataSetQuery(currentXml, dsName, queryText, {
				autoFillFields,
				autoFillParameters: autoFillFields,
				selectedFields,
			});
			const res = await saveXml(mutated);
			if (!res.ok) {
				send({ type: 'saved', ok: false, error: res.error });
				return;
			}
			persisted = true;
		}
		send({
			type: 'qbApplyToDataSet',
			dataSetName: dsName,
			queryText,
			autoFillFields,
			selectedFields,
			extractedParams,
			persisted,
		});
	}

	panel.webview.onDidReceiveMessage(
		async (raw: unknown) => {
			if (!raw || typeof raw !== 'object') {
				return;
			}
			const msg = raw as DcsWebviewMessage;
			if (typeof msg.type !== 'string') {
				return;
			}

			if (await wireQueryBuilderWebviewMessages(panel.webview, edtSrcRoot, raw, { isDcsMode: true })) {
				return;
			}

			if (msg.type === 'setDirtyState') {
				isDirty = Boolean(msg.dirty);
				return;
			}

			if (msg.type === 'ready') {
				ready = true;
				const activeTheme = readAgyUiThemeConfig();
				void panel.webview.postMessage({ type: 'agyThemeChanged', uiTheme: activeTheme });
				void panel.webview.postMessage({
					type: 'init',
					schema: currentSchema,
					fsPath: input.templateXmlFsPath,
					title: input.title,
					qbOpenMode: getQueryBuilderOpenMode(),
					qlFunctions: QUERY_LANGUAGE_FUNCTIONS,
					uiTheme: activeTheme,
					engineMeta,
				});
				while (pendingQueue.length > 0) {
					const queued = pendingQueue.shift();
					if (queued !== undefined) {
						void panel.webview.postMessage(queued);
					}
				}
				return;
			}

			if (msg.type === 'validateSchema') {
				const validation = validateFullSchema(msg.schema ?? currentSchema);
				send({ type: 'validationResult', ...validation });
				return;
			}

			if (msg.type === 'saveSchema' && msg.schema) {
				const validation = validateFullSchema(msg.schema);
				let nextXml = patchDcsXml(currentXml, currentSchema, msg.schema);
				if (msg.autoFillDataSetName) {
					const locateQuery = (items: readonly DcsDataSetDto[], target: string): string | undefined => {
						const lowered = target.trim().toLowerCase();
						for (const item of items) {
							if (item.kind === 'DataSetQuery' && item.name.trim().toLowerCase() === lowered) {
								return item.query;
							}
							if (item.kind === 'DataSetUnion') {
								const nested = locateQuery(item.items, target);
								if (nested !== undefined) {
									return nested;
								}
							}
						}
						return undefined;
					};
					const qText = locateQuery(msg.schema.dataSets, msg.autoFillDataSetName);
					if (qText !== undefined) {
						nextXml = setDcsDataSetQuery(nextXml, msg.autoFillDataSetName, qText, {
							autoFillFields: true,
							autoFillParameters: true,
							selectedFields: extractQuerySelectedFields(qText),
						});
					}
				}
				const res = await saveXml(nextXml);
				if (res.ok) {
					isDirty = false;
				}
				send({
					type: 'saved',
					ok: res.ok,
					error: res.error,
					schema: res.ok ? currentSchema : undefined,
					validation,
				});
				return;
			}

			if (msg.type === 'setDataSetQuery' && typeof msg.dataSetName === 'string' && typeof msg.queryText === 'string') {
				if (msg.queryText.trim()) {
					const check = validateDcsQuery(msg.queryText);
					if (!check.ok) {
						send({ type: 'saved', ok: false, error: check.error });
						return;
					}
				}
				const mutated = setDcsDataSetQuery(currentXml, msg.dataSetName, msg.queryText, {
					autoFillFields: Boolean(msg.autoFillFields),
					autoFillParameters: Boolean(msg.autoFillFields),
				});
				await commitXml(mutated);
				return;
			}

			if (msg.type === 'fillFieldsFromQuery' && typeof msg.dataSetName === 'string') {
				const qText = msg.queryText ?? '';
				const selectedFields = extractQuerySelectedFields(qText);
				const mutated = setDcsDataSetQuery(currentXml, msg.dataSetName, qText, {
					autoFillFields: true,
					autoFillParameters: true,
					selectedFields,
				});
				await commitXml(mutated);
				return;
			}

			if (msg.type === 'upsertDataSet' && msg.dataSet) {
				await commitXml(upsertDcsDataSetXml(currentXml, msg.dataSet, msg.prevName));
				return;
			}
			if (msg.type === 'deleteDataSet' && typeof msg.name === 'string') {
				await commitXml(deleteDcsDataSetXml(currentXml, msg.name));
				return;
			}
			if (msg.type === 'upsertDataSetField' && typeof msg.dataSetName === 'string' && msg.field) {
				await commitXml(
					upsertDcsDataSetFieldXml(
						currentXml,
						msg.dataSetName,
						msg.field as DcsDataSetFieldDto,
						msg.prevDataPath
					)
				);
				return;
			}
			if (msg.type === 'deleteDataSetField' && typeof msg.dataSetName === 'string' && typeof msg.dataPath === 'string') {
				await commitXml(deleteDcsDataSetFieldXml(currentXml, msg.dataSetName, msg.dataPath));
				return;
			}
			if (msg.type === 'upsertLink' && msg.link) {
				await commitXml(upsertDcsDataSetLinkXml(currentXml, msg.link, msg.index));
				return;
			}
			if (msg.type === 'deleteLink' && typeof msg.index === 'number') {
				await commitXml(deleteDcsDataSetLinkXml(currentXml, msg.index));
				return;
			}
			if (msg.type === 'upsertCalculatedField' && msg.field) {
				const cf = msg.field as DcsCalculatedFieldDto;
				if (cf.expression.trim()) {
					const check = validateDcsExpression(cf.expression);
					if (!check.ok) {
						send({ type: 'saved', ok: false, error: check.error });
						return;
					}
				}
				await commitXml(upsertDcsCalculatedFieldXml(currentXml, cf, msg.prevDataPath));
				return;
			}
			if (msg.type === 'deleteCalculatedField' && typeof msg.dataPath === 'string') {
				await commitXml(deleteDcsCalculatedFieldXml(currentXml, msg.dataPath));
				return;
			}
			if (msg.type === 'upsertTotalField' && msg.totalField) {
				if (msg.totalField.expression.trim()) {
					const check = validateDcsExpression(msg.totalField.expression);
					if (!check.ok) {
						send({ type: 'saved', ok: false, error: check.error });
						return;
					}
				}
				await commitXml(upsertDcsTotalFieldXml(currentXml, msg.totalField, msg.index));
				return;
			}
			if (msg.type === 'deleteTotalField' && typeof msg.index === 'number') {
				await commitXml(deleteDcsTotalFieldXml(currentXml, msg.index));
				return;
			}
			if (msg.type === 'upsertParameter' && msg.parameter) {
				await commitXml(upsertDcsParameterXml(currentXml, msg.parameter, msg.prevName));
				return;
			}
			if (msg.type === 'deleteParameter' && typeof msg.name === 'string') {
				await commitXml(deleteDcsParameterXml(currentXml, msg.name));
				return;
			}

			if (msg.type === 'openQueryBuilder' || msg.type === 'openQueryBuilderInTab') {
				const dsName = msg.dataSetName ?? '';
				const qText = msg.queryText ?? '';
				const autoFill = Boolean(msg.autoFillFields);
				const session = await openQueryBuilderSession(context, {
					sourceKind: 'dcs',
					title: dsName ? `СКД: ${input.title} — ${dsName}` : `СКД: ${input.title}`,
					subtitle: input.title,
					queryText: qText,
					edtSrcRoot,
					isDcsMode: true,
					supportsBatches: true,
					forceMode: msg.type === 'openQueryBuilderInTab' ? 'tab' : undefined,
					onApply: async (result) => {
						await applyQbToDataSet(dsName, result.queryText, autoFill);
					},
				});
				if (session.handledInHostModal) {
					send({
						type: 'openQueryBuilderModal',
						dataSetName: dsName,
						queryText: qText,
					});
				}
			}
		},
		undefined,
		context.subscriptions
	);
}

async function renderDcsStudioHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	title: string,
	uiTheme: AgyUiThemeConfig
): Promise<string> {
	const template = await loadWebviewTemplateWithFragments(extensionUri, 'dcs-editor.html');
	const agyCss = agyUiCssUri(webview, extensionUri);
	const assetUri = (name: string): string =>
		webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', name)).toString();
	const nonce = crypto.randomUUID();

	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyCss,
		AGY_UI_STYLE: uiTheme.visualStyle,
		AGY_UI_ACCENT: uiTheme.accentTheme,
		AGY_UI_COLOR_KIND: uiTheme.colorThemeKind ?? '',
		QB_CSS_URI: assetUri('query-builder.css'),
		CSS_URI: assetUri('dcs-editor.css'),
		QB_JS_URI: assetUri('query-builder.js'),
		JS_URI: assetUri('dcs-editor.js'),
		TITLE: escapeHtmlText(title),
	});
}

function escapeHtmlText(raw: string): string {
	const table: Readonly<Record<string, string>> = {
		'&': '&amp;',
		'<': '&lt;',
		'>': '&gt;',
		'"': '&quot;',
		"'": '&#39;',
	};
	return raw.replace(/[&<>"']/g, (ch) => table[ch] ?? ch);
}
