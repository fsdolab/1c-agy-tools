import * as fs from 'node:fs';
import * as path from 'node:path';

export type EdtTemplateTypeXml =
	| 'SpreadsheetDocument'
	| 'BinaryData'
	| 'ActiveDocument'
	| 'HTMLDocument'
	| 'TextDocument'
	| 'GeographicalSchema'
	| 'GraphicalSchema'
	| 'DataCompositionSchema'
	| 'DataCompositionAppearanceTemplate'
	| 'AddIn';

export type EdtTemplateTypeUi =
	| 'SPREADSHEET_DOCUMENT'
	| 'BINARY_DATA'
	| 'ACTIVE_DOCUMENT'
	| 'HTML_DOCUMENT'
	| 'TEXT_DOCUMENT'
	| 'GEOGRAPHICAL_SCHEMA'
	| 'GRAPHICAL_SCHEMA'
	| 'DATA_COMPOSITION_SCHEMA'
	| 'DATA_COMPOSITION_APPEARANCE_TEMPLATE'
	| 'ADD_IN';

export type TemplateMenuToken =
	| 'mdSpreadsheet'
	| 'mdDcs'
	| 'mdHtml'
	| 'mdText'
	| 'mdGeo'
	| 'mdGrs'
	| 'mdDcsat'
	| 'mdBinary';

export interface TemplateTypeSpec {
	readonly xmlValue: EdtTemplateTypeXml;
	readonly uiValue: EdtTemplateTypeUi;
	readonly labelRu: string;
	readonly primaryFileName: string;
	readonly altFileNames?: readonly string[];
	readonly menuToken: TemplateMenuToken;
	readonly omitInMdo: boolean;
	readonly binary: boolean;
	readonly supportsSourceFile: boolean;
	readonly openableInEditor: boolean;
}

export const TEMPLATE_TYPE_SPECS: readonly TemplateTypeSpec[] = [
	{
		xmlValue: 'SpreadsheetDocument',
		uiValue: 'SPREADSHEET_DOCUMENT',
		labelRu: 'Табличный документ',
		primaryFileName: 'Template.mxlx',
		altFileNames: ['Template.mxl'],
		menuToken: 'mdSpreadsheet',
		omitInMdo: true,
		binary: false,
		supportsSourceFile: false,
		openableInEditor: true,
	},
	{
		xmlValue: 'BinaryData',
		uiValue: 'BINARY_DATA',
		labelRu: 'Двоичные данные',
		primaryFileName: 'Template.bin',
		menuToken: 'mdBinary',
		omitInMdo: false,
		binary: true,
		supportsSourceFile: true,
		openableInEditor: false,
	},
	{
		xmlValue: 'ActiveDocument',
		uiValue: 'ACTIVE_DOCUMENT',
		labelRu: 'Active document',
		primaryFileName: 'Template.bin',
		menuToken: 'mdBinary',
		omitInMdo: false,
		binary: true,
		supportsSourceFile: true,
		openableInEditor: false,
	},
	{
		xmlValue: 'HTMLDocument',
		uiValue: 'HTML_DOCUMENT',
		labelRu: 'HTML-документ',
		primaryFileName: 'Template.htmldoc',
		altFileNames: ['ru.html'],
		menuToken: 'mdHtml',
		omitInMdo: false,
		binary: false,
		supportsSourceFile: true,
		openableInEditor: true,
	},
	{
		xmlValue: 'TextDocument',
		uiValue: 'TEXT_DOCUMENT',
		labelRu: 'Текстовый документ',
		primaryFileName: 'Template.txt',
		menuToken: 'mdText',
		omitInMdo: false,
		binary: false,
		supportsSourceFile: true,
		openableInEditor: true,
	},
	{
		xmlValue: 'GeographicalSchema',
		uiValue: 'GEOGRAPHICAL_SCHEMA',
		labelRu: 'Географическая схема',
		primaryFileName: 'Template.geo',
		menuToken: 'mdGeo',
		omitInMdo: false,
		binary: false,
		supportsSourceFile: true,
		openableInEditor: true,
	},
	{
		xmlValue: 'GraphicalSchema',
		uiValue: 'GRAPHICAL_SCHEMA',
		labelRu: 'Графическая схема',
		primaryFileName: 'Template.grs',
		menuToken: 'mdGrs',
		omitInMdo: false,
		binary: false,
		supportsSourceFile: true,
		openableInEditor: true,
	},
	{
		xmlValue: 'DataCompositionSchema',
		uiValue: 'DATA_COMPOSITION_SCHEMA',
		labelRu: 'Схема компоновки данных',
		primaryFileName: 'Template.dcs',
		menuToken: 'mdDcs',
		omitInMdo: false,
		binary: false,
		supportsSourceFile: false,
		openableInEditor: true,
	},
	{
		xmlValue: 'DataCompositionAppearanceTemplate',
		uiValue: 'DATA_COMPOSITION_APPEARANCE_TEMPLATE',
		labelRu: 'Макет оформления компоновки данных',
		primaryFileName: 'Template.dcsat',
		altFileNames: ['Template.dcat'],
		menuToken: 'mdDcsat',
		omitInMdo: false,
		binary: false,
		supportsSourceFile: false,
		openableInEditor: true,
	},
	{
		xmlValue: 'AddIn',
		uiValue: 'ADD_IN',
		labelRu: 'Внешняя компонента',
		primaryFileName: 'Template.bin',
		altFileNames: ['Template.addin'],
		menuToken: 'mdBinary',
		omitInMdo: false,
		binary: true,
		supportsSourceFile: true,
		openableInEditor: false,
	},
] as const;

const SPEC_BY_KEY = new Map<string, TemplateTypeSpec>();
for (const spec of TEMPLATE_TYPE_SPECS) {
	SPEC_BY_KEY.set(spec.xmlValue.toLowerCase(), spec);
	SPEC_BY_KEY.set(spec.uiValue.toLowerCase(), spec);
	SPEC_BY_KEY.set(spec.uiValue.replace(/_/g, '').toLowerCase(), spec);
	SPEC_BY_KEY.set(spec.labelRu.toLowerCase(), spec);
}

const DEFAULT_SPEC = TEMPLATE_TYPE_SPECS[0];

export function resolveTemplateContentSpec(raw?: string): TemplateTypeSpec {
	const trimmed = typeof raw === 'string' ? raw.trim() : '';
	if (!trimmed) {
		return DEFAULT_SPEC;
	}
	const lower = trimmed.toLowerCase();
	const direct = SPEC_BY_KEY.get(lower);
	if (direct) {
		return direct;
	}
	const compact = lower.replace(/[\s_-]+/g, '');
	return SPEC_BY_KEY.get(compact) ?? DEFAULT_SPEC;
}

export function normalizeTemplateTypeToXml(raw?: string): EdtTemplateTypeXml {
	return resolveTemplateContentSpec(raw).xmlValue;
}

export function normalizeTemplateTypeToUi(raw?: string): EdtTemplateTypeUi {
	return resolveTemplateContentSpec(raw).uiValue;
}

export function templatePayloadText(xmlType: EdtTemplateTypeXml, lang = 'ru'): string {
	switch (xmlType) {
		case 'SpreadsheetDocument': {
			const langName = lang.toLowerCase() === 'en' ? 'English' : 'Русский';
			return [
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<document xmlns="http://v8.1c.ru/8.2/data/spreadsheet" xmlns:style="http://v8.1c.ru/8.1/data/ui/style" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
				'\t<languageSettings>',
				`\t\t<currentLanguage>${lang}</currentLanguage>`,
				`\t\t<defaultLanguage>${lang}</defaultLanguage>`,
				'\t\t<languageInfo>',
				`\t\t\t<id>${lang}</id>`,
				`\t\t\t<code>${langName}</code>`,
				`\t\t\t<description>${langName}</description>`,
				'\t\t</languageInfo>',
				'\t</languageSettings>',
				'\t<columns>',
				'\t\t<size>10</size>',
				'\t</columns>',
				'\t<templateMode>true</templateMode>',
				'\t<defaultFormatIndex>1</defaultFormatIndex>',
				'\t<height>25</height>',
				'\t<vgRows>25</vgRows>',
				'\t<font faceName="Arial" height="9" bold="false" italic="false" underline="false" strikeout="false" kind="Absolute" scale="100"/>',
				'\t<format>',
				'\t\t<font>0</font>',
				'\t\t<width>72</width>',
				'\t</format>',
				'</document>',
				'',
			].join('\n');
		}
		case 'HTMLDocument':
			return [
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<htmldoc:HtmlDocument xmlns:htmldoc="http://g5.1c.ru/v8/dt/html-document">',
				`  <pages lang="${lang}"/>`,
				'</htmldoc:HtmlDocument>',
				'',
			].join('\n');
		case 'TextDocument':
			return '';
		case 'GeographicalSchema':
			return [
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<GeographicalSchema xmlns="http://v8.1c.ru/8.2/data/geographicalschema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"/>',
				'',
			].join('\n');
		case 'GraphicalSchema':
			return [
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<GraphicalSchema xmlns="http://v8.1c.ru/8.2/data/graphschema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"/>',
				'',
			].join('\n');
		case 'DataCompositionSchema':
			return [
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<DataCompositionSchema xmlns="http://v8.1c.ru/8.1/data-composition-system/schema" xmlns:dcscom="http://v8.1c.ru/8.1/data-composition-system/common" xmlns:dcscor="http://v8.1c.ru/8.1/data-composition-system/core" xmlns:dcsset="http://v8.1c.ru/8.1/data-composition-system/settings" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
				'  <dataSource>',
				'    <name>ИсточникДанных1</name>',
				'    <dataSourceType>Local</dataSourceType>',
				'  </dataSource>',
				'</DataCompositionSchema>',
				'',
			].join('\n');
		case 'DataCompositionAppearanceTemplate':
			return [
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<AppearanceTemplate xmlns="http://v8.1c.ru/8.1/data-composition-system/appearance-template" xmlns:dcscor="http://v8.1c.ru/8.1/data-composition-system/core" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"/>',
				'',
			].join('\n');
		case 'BinaryData':
		case 'ActiveDocument':
		case 'AddIn':
			return '';
	}
}

export function defaultHtmlPageText(): string {
	return '<!DOCTYPE html>\n<html><head><meta charset="utf-8"/></head><body></body></html>\n';
}

export interface WriteEdtTemplatePayloadOptions {
	readonly templateType?: string;
	readonly sourceFilePath?: string;
	readonly lang?: string;
	readonly overwrite?: boolean;
}

export interface WriteEdtTemplatePayloadResult {
	readonly primaryFile: string;
	readonly createdFiles: string[];
}

export function writeEdtTemplatePayload(
	templateDir: string,
	options?: WriteEdtTemplatePayloadOptions,
): WriteEdtTemplatePayloadResult {
	const spec = resolveTemplateContentSpec(options?.templateType);
	const lang = (options?.lang?.trim() || 'ru').replace(/[^a-zA-Z0-9_-]/g, '') || 'ru';
	const overwrite = options?.overwrite ?? true;
	const sourceFilePath = options?.sourceFilePath?.trim();
	const hasSource = Boolean(sourceFilePath && fs.existsSync(sourceFilePath) && fs.statSync(sourceFilePath).isFile());

	fs.mkdirSync(templateDir, { recursive: true });

	const primaryFile = path.join(templateDir, spec.primaryFileName);
	const createdFiles: string[] = [];

	const shouldWrite = (filePath: string): boolean => overwrite || !fs.existsSync(filePath);

	if (spec.xmlValue === 'HTMLDocument') {
		if (shouldWrite(primaryFile)) {
			fs.writeFileSync(primaryFile, templatePayloadText('HTMLDocument', lang), 'utf8');
			createdFiles.push(primaryFile);
		}
		const htmlFile = path.join(templateDir, `${lang}.html`);
		if (shouldWrite(htmlFile)) {
			if (hasSource && sourceFilePath) {
				fs.copyFileSync(sourceFilePath, htmlFile);
			} else {
				fs.writeFileSync(htmlFile, defaultHtmlPageText(), 'utf8');
			}
			createdFiles.push(htmlFile);
		}
		return { primaryFile, createdFiles };
	}

	if (spec.binary) {
		if (shouldWrite(primaryFile)) {
			if (hasSource && sourceFilePath) {
				fs.copyFileSync(sourceFilePath, primaryFile);
			} else {
				fs.writeFileSync(primaryFile, Buffer.alloc(0));
			}
			createdFiles.push(primaryFile);
		}
		return { primaryFile, createdFiles };
	}

	if (shouldWrite(primaryFile)) {
		if (hasSource && spec.supportsSourceFile && sourceFilePath) {
			fs.copyFileSync(sourceFilePath, primaryFile);
		} else {
			fs.writeFileSync(primaryFile, templatePayloadText(spec.xmlValue, lang), 'utf8');
		}
		createdFiles.push(primaryFile);
	}

	return { primaryFile, createdFiles };
}

export function readHtmldocPageLangs(htmldocPath: string): string[] {
	try {
		const raw = fs.readFileSync(htmldocPath, 'utf8');
		const langs: string[] = [];
		const re = /<pages\b[^>]*\blang=["']([^"']+)["']/gi;
		let m: RegExpExecArray | null;
		while ((m = re.exec(raw)) !== null) {
			const lang = m[1].trim();
			if (lang && !langs.includes(lang)) {
				langs.push(lang);
			}
		}
		return langs.length > 0 ? langs : ['ru'];
	} catch {
		return ['ru'];
	}
}

export function resolveHtmldocHtmlFileSync(templateDir: string, htmldocPath?: string): string | undefined {
	const candidateHtmldoc = htmldocPath ?? path.join(templateDir, 'Template.htmldoc');
	const langs = fs.existsSync(candidateHtmldoc) ? readHtmldocPageLangs(candidateHtmldoc) : ['ru'];
	for (const lang of langs) {
		const sibling = path.join(templateDir, `${lang}.html`);
		if (fs.existsSync(sibling)) {
			return sibling;
		}
		const nested = path.join(templateDir, 'Template', `${lang}.html`);
		if (fs.existsSync(nested)) {
			return nested;
		}
	}
	for (const fallbackDir of [templateDir, path.join(templateDir, 'Template')]) {
		if (!fs.existsSync(fallbackDir)) {
			continue;
		}
		try {
			const htmlEntry = fs
				.readdirSync(fallbackDir, { withFileTypes: true })
				.find((d) => d.isFile() && d.name.toLowerCase().endsWith('.html'));
			if (htmlEntry) {
				return path.join(fallbackDir, htmlEntry.name);
			}
		} catch {
			// ignore directory read failures
		}
	}
	return undefined;
}
