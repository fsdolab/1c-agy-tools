import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../shared/logger';
import {
	agyUiCssUri,
	buildAgyEngineBadgeMeta,
	onDidChangeAgyUiTheme,
	readAgyUiThemeConfig,
	type AgyEngineBadgeMeta,
	type AgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import { fillWebviewTemplate, loadWebviewTemplateWithFragments } from '../../shared/webviewTemplate';
import { registerFormPanel } from '../editors/formPanels';
import { revealOpenPanel, trackOpenPanel } from '../editors/openPanels';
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
import { QUERY_LANGUAGE_FUNCTIONS, extractQueryParameters, extractQuerySelectedFields } from './edtQueryBuilder';
import {
	getQueryBuilderOpenMode,
	openQueryBuilderSession,
	wireQueryBuilderWebviewMessages,
} from './queryBuilderHost';

const log = logger.scope('metadata');

export interface DcsEditorInput {
	/** Файл содержимого схемы: `Template.dcs` или `Templates/<Имя>/Ext/Template.xml`. */
	templateXmlFsPath: string;
	title: string;
	cwd?: string;
	schemaFlag?: string;
	edtSrcRoot?: string;
}

interface DcsPanelMessage {
	type?: string;
	schema?: DcsSchemaDto;
	autoFillDataSetName?: string;
	dirty?: boolean;
	dataSetName?: string;
	queryText?: string;
	autoFillFields?: boolean;
	dataSet?: DcsDataSetDto;
	prevName?: string;
	name?: string;
	field?: DcsDataSetFieldDto | DcsCalculatedFieldDto;
	prevDataPath?: string;
	dataPath?: string;
	link?: DcsDataSetLinkDto;
	index?: number;
	totalField?: DcsTotalFieldDto;
	parameter?: DcsParameterDto;
	isDcsMode?: boolean;
}

async function detectEdtSrcRoot(fsPath: string, cwd?: string): Promise<string | undefined> {
	const candidates: string[] = [];
	if (cwd) {
		candidates.push(cwd, path.join(cwd, 'src'));
	}
	let dir = path.dirname(fsPath);
	for (let i = 0; i < 10; i += 1) {
		candidates.push(dir);
		const parent = path.dirname(dir);
		if (parent === dir) {
			break;
		}
		dir = parent;
	}
	for (const candidate of candidates) {
		try {
			await fs.access(path.join(candidate, 'Configuration', 'Configuration.mdo'));
			return candidate;
		} catch {
			// проверяем следующий каталог
		}
	}
	return undefined;
}

function runFullDcsValidation(schema: DcsSchemaDto): { ok: boolean; errors: string[]; warnings: string[] } {
	const base = validateDcsSchema(schema);
	const errors = [...base.errors];
	const warnings = [...base.warnings];

	const checkDataSets = (items: readonly DcsDataSetDto[]): void => {
		for (const ds of items) {
			if (ds.kind === 'DataSetQuery' && ds.query.trim()) {
				const qRes = validateDcsQuery(ds.query);
				if (!qRes.ok && qRes.error) {
					errors.push(`Набор «${ds.name || '?'}»: ${qRes.error}`);
				}
			} else if (ds.kind === 'DataSetUnion') {
				checkDataSets(ds.items);
			}
		}
	};
	checkDataSets(schema.dataSets);

	for (const cf of schema.calculatedFields) {
		if (cf.expression.trim()) {
			const eRes = validateDcsExpression(cf.expression);
			if (!eRes.ok && eRes.error) {
				errors.push(`Вычисляемое поле «${cf.dataPath || '?'}»: ${eRes.error}`);
			}
		}
	}
	for (const tf of schema.totalFields) {
		if (tf.expression.trim()) {
			const eRes = validateDcsExpression(tf.expression);
			if (!eRes.ok && eRes.error) {
				errors.push(`Ресурс «${tf.dataPath || '?'}»: ${eRes.error}`);
			}
		}
	}

	return { ok: errors.length === 0, errors, warnings };
}

function sameArray(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
	const aa = a ?? [];
	const bb = b ?? [];
	if (aa.length !== bb.length) {
		return false;
	}
	for (let i = 0; i < aa.length; i += 1) {
		if (aa[i] !== bb[i]) {
			return false;
		}
	}
	return true;
}

function sameUseRestriction(
	a: DcsDataSetFieldDto['useRestriction'],
	b: DcsDataSetFieldDto['useRestriction']
): boolean {
	return (
		Boolean(a?.field) === Boolean(b?.field)
		&& Boolean(a?.condition) === Boolean(b?.condition)
		&& Boolean(a?.group) === Boolean(b?.group)
		&& Boolean(a?.order) === Boolean(b?.order)
		&& (a !== undefined) === (b !== undefined)
	);
}

function sameLocalStrings(
	a: readonly { readonly lang: string; readonly content: string }[] | undefined,
	b: readonly { readonly lang: string; readonly content: string }[] | undefined
): boolean {
	const aa = a ?? [];
	const bb = b ?? [];
	if (aa.length !== bb.length) {
		return false;
	}
	for (let i = 0; i < aa.length; i += 1) {
		if (aa[i].lang !== bb[i].lang || aa[i].content !== bb[i].content) {
			return false;
		}
	}
	return true;
}

function sameDataSetField(a: DcsDataSetFieldDto, b: DcsDataSetFieldDto): boolean {
	return (
		(a.xsiType || 'DataSetFieldField') === (b.xsiType || 'DataSetFieldField')
		&& a.dataPath === b.dataPath
		&& a.field === b.field
		&& (a.title ?? '') === (b.title ?? '')
		&& (a.titleValue?.format ?? '') === (b.titleValue?.format ?? '')
		&& (a.titleValue?.text ?? '') === (b.titleValue?.text ?? '')
		&& sameLocalStrings(a.titleValue?.localStrings, b.titleValue?.localStrings)
		&& sameUseRestriction(a.useRestriction, b.useRestriction)
		&& sameArray(a.valueType, b.valueType)
		&& (a.roleXml ?? '') === (b.roleXml ?? '')
		&& (a.extraXml ?? '') === (b.extraXml ?? '')
	);
}

function sameDataSetLink(a: DcsDataSetLinkDto, b: DcsDataSetLinkDto): boolean {
	return (
		a.sourceDataSet === b.sourceDataSet
		&& a.destinationDataSet === b.destinationDataSet
		&& a.sourceExpression === b.sourceExpression
		&& a.destinationExpression === b.destinationExpression
		&& (a.parameter ?? '') === (b.parameter ?? '')
		&& Boolean(a.parameterListAllowed) === Boolean(b.parameterListAllowed)
		&& Boolean(a.required) === Boolean(b.required)
		&& (a.linkConditionExpression ?? '') === (b.linkConditionExpression ?? '')
		&& (a.startExpression ?? '') === (b.startExpression ?? '')
	);
}

function sameCalculatedField(a: DcsCalculatedFieldDto, b: DcsCalculatedFieldDto): boolean {
	return (
		a.dataPath === b.dataPath
		&& a.expression === b.expression
		&& (a.title ?? '') === (b.title ?? '')
		&& (a.presentationExpression ?? '') === (b.presentationExpression ?? '')
		&& sameArray(a.valueType, b.valueType)
		&& sameUseRestriction(a.useRestriction, b.useRestriction)
		&& (a.extraXml ?? '') === (b.extraXml ?? '')
	);
}

function sameTotalField(a: DcsTotalFieldDto, b: DcsTotalFieldDto): boolean {
	return (
		a.dataPath === b.dataPath
		&& a.expression === b.expression
		&& sameArray(a.groups, b.groups)
	);
}

function sameParameter(a: DcsParameterDto, b: DcsParameterDto): boolean {
	return (
		a.name === b.name
		&& (a.title ?? '') === (b.title ?? '')
		&& sameArray(a.valueType, b.valueType)
		&& sameArray(a.values, b.values)
		&& (a.expression ?? '') === (b.expression ?? '')
		&& a.useRestriction === b.useRestriction
		&& a.valueListAllowed === b.valueListAllowed
		&& a.availableAsField === b.availableAsField
		&& a.denyIncompleteValues === b.denyIncompleteValues
		&& a.use === b.use
		&& (a.extraXml ?? '') === (b.extraXml ?? '')
	);
}

function applySchemaDiffToXml(baseXml: string, prev: DcsSchemaDto, next: DcsSchemaDto): string {
	if (!baseXml.includes('<DataCompositionSchema') && !baseXml.includes('<schema')) {
		return serializeDcsXml(next);
	}

	let xml = baseXml;

	// 1. DataSets
	const nextDsNames = new Set(next.dataSets.map((ds) => ds.name.trim().toLowerCase()));
	for (const prevDs of prev.dataSets) {
		if (!nextDsNames.has(prevDs.name.trim().toLowerCase())) {
			xml = deleteDcsDataSetXml(xml, prevDs.name);
		}
	}
	for (const nextDs of next.dataSets) {
		const prevDs = prev.dataSets.find(
			(d) => d.name.trim().toLowerCase() === nextDs.name.trim().toLowerCase()
		);
		if (!prevDs) {
			xml = upsertDcsDataSetXml(xml, nextDs);
			continue;
		}
		if (
			prevDs.kind !== nextDs.kind
			|| nextDs.kind === 'DataSetUnion'
			|| nextDs.kind === 'DataSetObject'
			|| (prevDs.kind === 'DataSetQuery'
				&& nextDs.kind === 'DataSetQuery'
				&& ((prevDs.dataSource ?? '') !== (nextDs.dataSource ?? '')
					|| prevDs.autoFillFields !== nextDs.autoFillFields))
		) {
			if (JSON.stringify(prevDs) !== JSON.stringify(nextDs)) {
				xml = upsertDcsDataSetXml(xml, nextDs, prevDs.name);
			}
			continue;
		}
		if (prevDs.kind === 'DataSetQuery' && nextDs.kind === 'DataSetQuery') {
			if (prevDs.query !== nextDs.query) {
				xml = setDcsDataSetQuery(xml, nextDs.name, nextDs.query);
			}
			const nextFieldPaths = new Set(nextDs.fields.map((f) => f.dataPath.trim().toLowerCase()));
			for (const pf of prevDs.fields) {
				if (!nextFieldPaths.has(pf.dataPath.trim().toLowerCase())) {
					xml = deleteDcsDataSetFieldXml(xml, nextDs.name, pf.dataPath);
				}
			}
			for (const nf of nextDs.fields) {
				const pf = prevDs.fields.find(
					(f) => f.dataPath.trim().toLowerCase() === nf.dataPath.trim().toLowerCase()
				);
				if (!pf || !sameDataSetField(pf, nf)) {
					xml = upsertDcsDataSetFieldXml(xml, nextDs.name, nf, pf?.dataPath);
				}
			}
		}
	}

	// 2. DataSetLinks
	if (
		prev.dataSetLinks.length !== next.dataSetLinks.length
		|| prev.dataSetLinks.some((l, i) => !sameDataSetLink(l, next.dataSetLinks[i]))
	) {
		for (let i = prev.dataSetLinks.length - 1; i >= next.dataSetLinks.length; i -= 1) {
			xml = deleteDcsDataSetLinkXml(xml, i);
		}
		for (let i = 0; i < next.dataSetLinks.length; i += 1) {
			const prevLink = prev.dataSetLinks[i];
			const nextLink = next.dataSetLinks[i];
			if (!prevLink || !sameDataSetLink(prevLink, nextLink)) {
				xml = upsertDcsDataSetLinkXml(xml, nextLink, prevLink ? i : undefined);
			}
		}
	}

	// 3. CalculatedFields
	const nextCalcPaths = new Set(next.calculatedFields.map((c) => c.dataPath.trim().toLowerCase()));
	for (const prevCf of prev.calculatedFields) {
		if (!nextCalcPaths.has(prevCf.dataPath.trim().toLowerCase())) {
			xml = deleteDcsCalculatedFieldXml(xml, prevCf.dataPath);
		}
	}
	for (const nextCf of next.calculatedFields) {
		const prevCf = prev.calculatedFields.find(
			(c) => c.dataPath.trim().toLowerCase() === nextCf.dataPath.trim().toLowerCase()
		);
		if (!prevCf || !sameCalculatedField(prevCf, nextCf)) {
			xml = upsertDcsCalculatedFieldXml(xml, nextCf, prevCf?.dataPath);
		}
	}

	// 4. TotalFields
	if (
		prev.totalFields.length !== next.totalFields.length
		|| prev.totalFields.some((t, i) => !sameTotalField(t, next.totalFields[i]))
	) {
		for (let i = prev.totalFields.length - 1; i >= next.totalFields.length; i -= 1) {
			xml = deleteDcsTotalFieldXml(xml, i);
		}
		for (let i = 0; i < next.totalFields.length; i += 1) {
			const prevTf = prev.totalFields[i];
			const nextTf = next.totalFields[i];
			if (!prevTf || !sameTotalField(prevTf, nextTf)) {
				xml = upsertDcsTotalFieldXml(xml, nextTf, prevTf ? i : undefined);
			}
		}
	}

	// 5. Parameters
	const nextParamNames = new Set(next.parameters.map((p) => p.name.trim().toLowerCase()));
	for (const prevP of prev.parameters) {
		if (!nextParamNames.has(prevP.name.trim().toLowerCase())) {
			xml = deleteDcsParameterXml(xml, prevP.name);
		}
	}
	for (const nextP of next.parameters) {
		const prevP = prev.parameters.find(
			(p) => p.name.trim().toLowerCase() === nextP.name.trim().toLowerCase()
		);
		if (!prevP || !sameParameter(prevP, nextP)) {
			xml = upsertDcsParameterXml(xml, nextP, prevP?.name);
		}
	}

	return xml;
}

/** Открывает нативный редактор схемы компоновки данных (СКД / DCS) без внешних утилит. */
export async function openDcsEditorPanel(
	context: vscode.ExtensionContext,
	input: DcsEditorInput
): Promise<void> {
	if (revealOpenPanel('dcsEditor', input.templateXmlFsPath)) {
		return;
	}

	let rawFile: string;
	try {
		rawFile = await fs.readFile(input.templateXmlFsPath, 'utf8');
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		void vscode.window.showErrorMessage(`Схема компоновки не прочитана: ${msg}`);
		return;
	}

	const hasBom = rawFile.startsWith('\ufeff');
	let currentXmlText = hasBom ? rawFile.slice(1) : rawFile;
	const format = detectDcsFormat(input.templateXmlFsPath, rawFile);
	const parseStart = performance.now();
	let currentSchema = parseDcsXml(currentXmlText, format);
	const parseMs = performance.now() - parseStart;
	const uiTheme = readAgyUiThemeConfig();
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
	const edtSrcRoot = input.edtSrcRoot ?? (await detectEdtSrcRoot(input.templateXmlFsPath, input.cwd));

	const webviewRoot = vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview');
	const panel = vscode.window.createWebviewPanel(
		'1cDcsEditor',
		`СКД: ${input.title}`,
		vscode.ViewColumn.Active,
		{ enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [webviewRoot] }
	);
	registerFormPanel(panel);
	trackOpenPanel('dcsEditor', input.templateXmlFsPath, panel);

	let panelDisposed = false;
	let webviewDirty = false;
	const themeDisposable = onDidChangeAgyUiTheme((nextTheme) => {
		if (!panelDisposed) {
			void panel.webview.postMessage({ type: 'agyThemeChanged', uiTheme: nextTheme });
		}
	});
	panel.onDidDispose(() => {
		panelDisposed = true;
		themeDisposable.dispose();
	});

	panel.webview.html = await loadHtml(
		panel.webview,
		context.extensionUri,
		currentSchema,
		input.templateXmlFsPath,
		input.title,
		uiTheme,
		engineMeta
	);

	async function persistXml(nextXml: string): Promise<{ ok: boolean; error?: string }> {
		try {
			const toWrite = hasBom ? `\ufeff${nextXml}` : nextXml;
			await fs.writeFile(input.templateXmlFsPath, toWrite, 'utf8');
			currentXmlText = nextXml;
			currentSchema = parseDcsXml(currentXmlText, format);
			return { ok: true };
		} catch (err) {
			const error = err instanceof Error ? err.message : String(err);
			log.error(`dcsEditorPanel persistXml: ${error}`);
			return { ok: false, error };
		}
	}

	async function commitMutation(mutatedXml: string): Promise<void> {
		const res = await persistXml(mutatedXml);
		if (res.ok) {
			webviewDirty = false;
		}
		if (!panelDisposed) {
			void panel.webview.postMessage({
				type: 'saved',
				ok: res.ok,
				error: res.error,
				schema: res.ok ? currentSchema : undefined,
			});
		}
	}

	async function applyQbResultToDataSet(
		dataSetName: string,
		queryText: string,
		autoFillFields: boolean
	): Promise<void> {
		const selectedFields = autoFillFields ? extractQuerySelectedFields(queryText) : [];
		const extractedParams = autoFillFields ? extractQueryParameters(queryText) : [];
		let persisted = false;

		if (dataSetName && (panelDisposed || !webviewDirty)) {
			const mutated = setDcsDataSetQuery(currentXmlText, dataSetName, queryText, {
				autoFillFields,
				autoFillParameters: autoFillFields,
				selectedFields,
			});
			const res = await persistXml(mutated);
			if (!res.ok) {
				if (!panelDisposed) {
					void panel.webview.postMessage({ type: 'saved', ok: false, error: res.error });
				}
				return;
			}
			persisted = true;
		}
		if (!panelDisposed) {
			void panel.webview.postMessage({
				type: 'qbApplyToDataSet',
				dataSetName,
				queryText,
				autoFillFields,
				selectedFields,
				extractedParams,
				persisted,
			});
		}
	}

	panel.webview.onDidReceiveMessage(
		async (rawMsg: unknown) => {
			if (!rawMsg || typeof rawMsg !== 'object') {
				return;
			}
			const msg = rawMsg as DcsPanelMessage;
			if (typeof msg.type !== 'string') {
				return;
			}

			if (await wireQueryBuilderWebviewMessages(panel.webview, edtSrcRoot, rawMsg, { isDcsMode: true })) {
				return;
			}

			if (msg.type === 'setDirtyState') {
				webviewDirty = Boolean(msg.dirty);
				return;
			}

			if (msg.type === 'ready') {
				void panel.webview.postMessage({
					type: 'init',
					schema: currentSchema,
					fsPath: input.templateXmlFsPath,
					title: input.title,
					qbOpenMode: getQueryBuilderOpenMode(),
					qlFunctions: QUERY_LANGUAGE_FUNCTIONS,
				});
				return;
			}

			if (msg.type === 'validateSchema') {
				const targetSchema = msg.schema ?? currentSchema;
				const validation = runFullDcsValidation(targetSchema);
				void panel.webview.postMessage({ type: 'validationResult', ...validation });
				return;
			}

			if (msg.type === 'saveSchema' && msg.schema) {
				const validation = runFullDcsValidation(msg.schema);
				let nextXml = applySchemaDiffToXml(currentXmlText, currentSchema, msg.schema);
				if (msg.autoFillDataSetName) {
					const findDsQuery = (items: readonly DcsDataSetDto[], targetName: string): string | undefined => {
						const low = targetName.trim().toLowerCase();
						for (const item of items) {
							if (item.kind === 'DataSetQuery' && item.name.trim().toLowerCase() === low) {
								return item.query;
							}
							if (item.kind === 'DataSetUnion') {
								const nested = findDsQuery(item.items, targetName);
								if (nested !== undefined) {
									return nested;
								}
							}
						}
						return undefined;
					};
					const qText = findDsQuery(msg.schema.dataSets, msg.autoFillDataSetName);
					if (qText !== undefined) {
						nextXml = setDcsDataSetQuery(nextXml, msg.autoFillDataSetName, qText, {
							autoFillFields: true,
							autoFillParameters: true,
							selectedFields: extractQuerySelectedFields(qText),
						});
					}
				}
				const res = await persistXml(nextXml);
				if (res.ok) {
					webviewDirty = false;
				}
				if (!panelDisposed) {
					void panel.webview.postMessage({
						type: 'saved',
						ok: res.ok,
						error: res.error,
						schema: res.ok ? currentSchema : undefined,
						validation,
					});
				}
				return;
			}

			if (msg.type === 'setDataSetQuery' && typeof msg.dataSetName === 'string' && typeof msg.queryText === 'string') {
				if (msg.queryText.trim()) {
					const check = validateDcsQuery(msg.queryText);
					if (!check.ok) {
						void panel.webview.postMessage({ type: 'saved', ok: false, error: check.error });
						return;
					}
				}
				const mutated = setDcsDataSetQuery(currentXmlText, msg.dataSetName, msg.queryText, {
					autoFillFields: Boolean(msg.autoFillFields),
					autoFillParameters: Boolean(msg.autoFillFields),
				});
				await commitMutation(mutated);
				return;
			}

			if (msg.type === 'fillFieldsFromQuery' && typeof msg.dataSetName === 'string') {
				const qText = msg.queryText ?? '';
				const selectedFields = extractQuerySelectedFields(qText);
				const mutated = setDcsDataSetQuery(currentXmlText, msg.dataSetName, qText, {
					autoFillFields: true,
					autoFillParameters: true,
					selectedFields,
				});
				await commitMutation(mutated);
				return;
			}

			if (msg.type === 'upsertDataSet' && msg.dataSet) {
				await commitMutation(upsertDcsDataSetXml(currentXmlText, msg.dataSet, msg.prevName));
				return;
			}
			if (msg.type === 'deleteDataSet' && typeof msg.name === 'string') {
				await commitMutation(deleteDcsDataSetXml(currentXmlText, msg.name));
				return;
			}
			if (msg.type === 'upsertDataSetField' && typeof msg.dataSetName === 'string' && msg.field) {
				await commitMutation(
					upsertDcsDataSetFieldXml(
						currentXmlText,
						msg.dataSetName,
						msg.field as DcsDataSetFieldDto,
						msg.prevDataPath
					)
				);
				return;
			}
			if (msg.type === 'deleteDataSetField' && typeof msg.dataSetName === 'string' && typeof msg.dataPath === 'string') {
				await commitMutation(deleteDcsDataSetFieldXml(currentXmlText, msg.dataSetName, msg.dataPath));
				return;
			}
			if (msg.type === 'upsertLink' && msg.link) {
				await commitMutation(upsertDcsDataSetLinkXml(currentXmlText, msg.link, msg.index));
				return;
			}
			if (msg.type === 'deleteLink' && typeof msg.index === 'number') {
				await commitMutation(deleteDcsDataSetLinkXml(currentXmlText, msg.index));
				return;
			}
			if (msg.type === 'upsertCalculatedField' && msg.field) {
				const cf = msg.field as DcsCalculatedFieldDto;
				if (cf.expression.trim()) {
					const check = validateDcsExpression(cf.expression);
					if (!check.ok) {
						void panel.webview.postMessage({ type: 'saved', ok: false, error: check.error });
						return;
					}
				}
				await commitMutation(upsertDcsCalculatedFieldXml(currentXmlText, cf, msg.prevDataPath));
				return;
			}
			if (msg.type === 'deleteCalculatedField' && typeof msg.dataPath === 'string') {
				await commitMutation(deleteDcsCalculatedFieldXml(currentXmlText, msg.dataPath));
				return;
			}
			if (msg.type === 'upsertTotalField' && msg.totalField) {
				if (msg.totalField.expression.trim()) {
					const check = validateDcsExpression(msg.totalField.expression);
					if (!check.ok) {
						void panel.webview.postMessage({ type: 'saved', ok: false, error: check.error });
						return;
					}
				}
				await commitMutation(upsertDcsTotalFieldXml(currentXmlText, msg.totalField, msg.index));
				return;
			}
			if (msg.type === 'deleteTotalField' && typeof msg.index === 'number') {
				await commitMutation(deleteDcsTotalFieldXml(currentXmlText, msg.index));
				return;
			}
			if (msg.type === 'upsertParameter' && msg.parameter) {
				await commitMutation(upsertDcsParameterXml(currentXmlText, msg.parameter, msg.prevName));
				return;
			}
			if (msg.type === 'deleteParameter' && typeof msg.name === 'string') {
				await commitMutation(deleteDcsParameterXml(currentXmlText, msg.name));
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
						await applyQbResultToDataSet(dsName, result.queryText, autoFill);
					},
				});
				if (session.handledInHostModal && !panelDisposed) {
					void panel.webview.postMessage({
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

async function loadHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	schema: DcsSchemaDto,
	fsPath: string,
	title: string,
	uiTheme: AgyUiThemeConfig,
	engineMeta: AgyEngineBadgeMeta
): Promise<string> {
	const template = await loadWebviewTemplateWithFragments(extensionUri, 'dcs-editor.html');
	const agyCssUri = agyUiCssUri(webview, extensionUri);
	const baseCssUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'metadata-object.css')
	);
	const qbCssUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'query-builder.css')
	);
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'dcs-editor.css'));
	const qbJsUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'query-builder.js')
	);
	const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'dcs-editor.js'));
	const nonce = randomUUID();
	const initialJson = JSON.stringify({
		schema,
		fsPath,
		title,
		qbOpenMode: getQueryBuilderOpenMode(),
		qlFunctions: QUERY_LANGUAGE_FUNCTIONS,
		uiTheme,
		engineMeta,
	}).replaceAll('<', String.raw`\u003c`);

	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyCssUri,
		AGY_UI_STYLE: uiTheme.visualStyle,
		AGY_UI_ACCENT: uiTheme.accentTheme,
		BASE_CSS_URI: baseCssUri.toString(),
		QB_CSS_URI: qbCssUri.toString(),
		CSS_URI: cssUri.toString(),
		QB_JS_URI: qbJsUri.toString(),
		JS_URI: jsUri.toString(),
		TITLE: escapeHtml(title),
		INITIAL_JSON: initialJson,
	});
}

function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}
