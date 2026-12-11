/**
 * Нативный TypeScript-парсер, сериализатор и мутатор настроек динамического списка 1C:EDT
 * (`Attributes/<AttrName>/ExtInfo/ListSettings.dcss` + fallback для встроенного `<listSettings>` в `Form.form`).
 *
 * Clean-room реализация спецификации `DcsV8Serializer.writeSettings` 1C:EDT 2026.2.
 * @module edtDynamicListSettings
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
	detectXmlEol,
	escapeXmlText,
	getElementInnerText,
	getElementRawXml,
	parseConditionalAppearanceElement,
	parseDcsFilterSection,
	parseDcsValue,
	parseLocalStringValue,
	parseXmlAttributes,
	reindentBlock,
	scanDirectXmlChildren,
	serializeConditionalAppearanceSection,
	serializeDcsFilterSection,
	serializeDcsValue,
	serializeLocalStringElement,
	type ConditionalAppearanceDocumentDto,
	type DcsFilterSectionDto,
	type DcsLocalStringValueDto,
	type DcsValueDto,
	type DcsViewMode,
	type XmlElementSlice,
} from './edtConditionalAppearance';

export const LIST_SETTINGS_ROOT_OPEN_TAG =
	'<Settings xmlns="http://v8.1c.ru/8.1/data-composition-system/settings"' +
	' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"' +
	' xmlns:xs="http://www.w3.org/2001/XMLSchema"' +
	' xmlns:v8="http://v8.1c.ru/8.1/data/core"' +
	' xmlns:v8ui="http://v8.1c.ru/8.1/data/ui"' +
	' xmlns:style="http://v8.1c.ru/8.1/data/ui/style"' +
	' xmlns:sys="http://v8.1c.ru/8.1/data/ui/fonts/system"' +
	' xmlns:web="http://v8.1c.ru/8.1/data/ui/colors/web"' +
	' xmlns:win="http://v8.1c.ru/8.1/data/ui/colors/windows"' +
	' xmlns:dcscor="http://v8.1c.ru/8.1/data-composition-system/core">';

export type DcsSortDirection = 'Asc' | 'Desc';

export type DcsGroupType = 'Items' | 'Hierarchy' | 'HierarchyOnly' | string;

export type SelectedFieldItemDto =
	| {
			readonly kind: 'field';
			readonly use?: boolean;
			readonly field: string;
			readonly title?: DcsLocalStringValueDto;
			readonly titleFormat?: 'lwsTitle' | 'title';
			readonly viewMode?: DcsViewMode;
			readonly unknownXml?: readonly string[];
	  }
	| {
			readonly kind: 'folder';
			readonly use?: boolean;
			readonly field?: string;
			readonly title?: DcsLocalStringValueDto;
			readonly titleFormat?: 'lwsTitle' | 'title';
			readonly items: readonly SelectedFieldItemDto[];
			readonly placement?: string;
			readonly viewMode?: DcsViewMode;
			readonly unknownXml?: readonly string[];
	  }
	| {
			readonly kind: 'auto';
			readonly use?: boolean;
			readonly unknownXml?: readonly string[];
	  };

export interface SelectionSectionDto {
	readonly items: readonly SelectedFieldItemDto[];
	readonly viewMode?: DcsViewMode;
	readonly userSettingID?: string;
	readonly userSettingPresentation?: DcsLocalStringValueDto;
	readonly unknownXml?: readonly string[];
}

export type OrderItemDto =
	| {
			readonly kind: 'field';
			readonly use?: boolean;
			readonly field: string;
			readonly orderType: DcsSortDirection;
			readonly viewMode?: DcsViewMode;
			readonly unknownXml?: readonly string[];
	  }
	| {
			readonly kind: 'auto';
			readonly use?: boolean;
			readonly unknownXml?: readonly string[];
	  };

export interface OrderSectionDto {
	readonly items: readonly OrderItemDto[];
	readonly viewMode?: DcsViewMode;
	readonly userSettingID?: string;
	readonly userSettingPresentation?: DcsLocalStringValueDto;
	readonly unknownXml?: readonly string[];
}

export type GroupFieldItemDto =
	| {
			readonly kind: 'field';
			readonly use?: boolean;
			readonly field: string;
			readonly groupType: DcsGroupType;
			readonly periodAdditionType?: string;
			readonly periodAdditionBegin?: DcsValueDto;
			readonly periodAdditionEnd?: DcsValueDto;
			readonly unknownXml?: readonly string[];
	  }
	| {
			readonly kind: 'auto';
			readonly use?: boolean;
			readonly unknownXml?: readonly string[];
	  };

export interface StructureItemGroupDto {
	readonly kind: 'StructureItemGroup';
	readonly use?: boolean;
	readonly name?: string;
	readonly groupItems: readonly GroupFieldItemDto[];
	readonly filter?: DcsFilterSectionDto;
	readonly order?: OrderSectionDto;
	readonly selection?: SelectionSectionDto;
	readonly conditionalAppearance?: ConditionalAppearanceDocumentDto;
	readonly outputParametersRawXml?: string;
	readonly items?: readonly StructureItemDto[];
	readonly id?: string;
	readonly viewMode?: DcsViewMode;
	readonly userSettingID?: string;
	readonly userSettingPresentation?: DcsLocalStringValueDto;
	readonly itemsViewMode?: DcsViewMode;
	readonly itemsUserSettingID?: string;
	readonly itemsUserSettingPresentation?: DcsLocalStringValueDto;
	readonly groupState?: string;
	readonly unknownXml?: readonly string[];
}

export interface StructureItemRawDto {
	readonly kind: 'raw';
	readonly xsiType?: string;
	readonly rawXml: string;
}

export type StructureItemDto = StructureItemGroupDto | StructureItemRawDto;

export interface DynamicListSettingsDto {
	readonly userFieldsRawXml?: string;
	readonly selection?: SelectionSectionDto;
	readonly filter?: DcsFilterSectionDto;
	readonly dataParametersRawXml?: string;
	readonly order?: OrderSectionDto;
	readonly conditionalAppearance?: ConditionalAppearanceDocumentDto;
	readonly outputParametersRawXml?: string;
	readonly items: readonly StructureItemDto[];
	readonly additionalPropertiesRawXml?: string;
	readonly itemsViewMode?: DcsViewMode;
	readonly itemsUserSettingID?: string;
	readonly itemsUserSettingPresentation?: DcsLocalStringValueDto;
	readonly rootOpenTag?: string;
	readonly unknownXml?: readonly string[];
	readonly source?: 'dcss' | 'inline' | 'none';
}

export interface DynamicListSettingsSummaryDto {
	readonly filterCount: number;
	readonly orderCount: number;
	readonly groupCount: number;
	readonly appearanceCount: number;
}

function stripNsPrefix(typeName: string): string {
	const idx = typeName.indexOf(':');
	return idx >= 0 ? typeName.slice(idx + 1) : typeName;
}

function getXsiType(attrs: Record<string, string>): string | undefined {
	return attrs['xsi:type'] ?? attrs.type;
}

export function resolveDynamicListSettingsPath(formPath: string, attrName: string): string {
	return path.join(path.dirname(formPath), 'Attributes', attrName, 'ExtInfo', 'ListSettings.dcss');
}

function parseSelectedFieldItem(xml: string, itemEl: XmlElementSlice): SelectedFieldItemDto {
	const attrs = parseXmlAttributes(itemEl.attrsText);
	const xsiType = stripNsPrefix(getXsiType(attrs) ?? '');
	const children = itemEl.selfClosing ? [] : scanDirectXmlChildren(xml, itemEl.openTagEnd, itemEl.closeTagStart);

	if (xsiType === 'SelectedItemAuto') {
		let use: boolean | undefined;
		const unknownXml: string[] = [];
		for (const ch of children) {
			if (ch.localName === 'use') {
				use = getElementInnerText(xml, ch).trim() !== 'false';
			} else {
				unknownXml.push(getElementRawXml(xml, ch));
			}
		}
		return {
			kind: 'auto',
			...(use === false ? { use: false } : {}),
			...(unknownXml.length > 0 ? { unknownXml } : {}),
		};
	}

	if (xsiType === 'SelectedItemFolder') {
		let use: boolean | undefined;
		let field: string | undefined;
		let title: DcsLocalStringValueDto | undefined;
		let titleFormat: 'lwsTitle' | 'title' | undefined;
		const items: SelectedFieldItemDto[] = [];
		let placement: string | undefined;
		let viewMode: DcsViewMode | undefined;
		const unknownXml: string[] = [];

		for (const ch of children) {
			switch (ch.localName) {
				case 'use':
					use = getElementInnerText(xml, ch).trim() !== 'false';
					break;
				case 'field':
					field = getElementInnerText(xml, ch).trim();
					break;
				case 'lwsTitle':
					title = parseLocalStringValue(xml, ch);
					titleFormat = 'lwsTitle';
					break;
				case 'title':
					title = parseLocalStringValue(xml, ch) ?? { format: 'string', text: getElementInnerText(xml, ch) };
					titleFormat = 'title';
					break;
				case 'item':
				case 'items':
					items.push(parseSelectedFieldItem(xml, ch));
					break;
				case 'placement':
					placement = getElementInnerText(xml, ch).trim();
					break;
				case 'viewMode':
					viewMode = getElementInnerText(xml, ch).trim();
					break;
				default:
					unknownXml.push(getElementRawXml(xml, ch));
					break;
			}
		}

		return {
			kind: 'folder',
			...(use === false ? { use: false } : {}),
			...(field !== undefined ? { field } : {}),
			...(title ? { title } : {}),
			...(titleFormat ? { titleFormat } : {}),
			items,
			...(placement ? { placement } : {}),
			...(viewMode ? { viewMode } : {}),
			...(unknownXml.length > 0 ? { unknownXml } : {}),
		};
	}

	let use: boolean | undefined;
	let field = '';
	let title: DcsLocalStringValueDto | undefined;
	let titleFormat: 'lwsTitle' | 'title' | undefined;
	let viewMode: DcsViewMode | undefined;
	const unknownXml: string[] = [];

	for (const ch of children) {
		switch (ch.localName) {
			case 'use':
				use = getElementInnerText(xml, ch).trim() !== 'false';
				break;
			case 'field':
				field = getElementInnerText(xml, ch).trim();
				break;
			case 'lwsTitle':
				title = parseLocalStringValue(xml, ch);
				titleFormat = 'lwsTitle';
				break;
			case 'title':
				title = parseLocalStringValue(xml, ch) ?? { format: 'string', text: getElementInnerText(xml, ch) };
				titleFormat = 'title';
				break;
			case 'viewMode':
				viewMode = getElementInnerText(xml, ch).trim();
				break;
			default:
				unknownXml.push(getElementRawXml(xml, ch));
				break;
		}
	}

	return {
		kind: 'field',
		...(use === false ? { use: false } : {}),
		field,
		...(title ? { title } : {}),
		...(titleFormat ? { titleFormat } : {}),
		...(viewMode ? { viewMode } : {}),
		...(unknownXml.length > 0 ? { unknownXml } : {}),
	};
}

function parseSelectionSection(xml: string, selEl: XmlElementSlice): SelectionSectionDto {
	const items: SelectedFieldItemDto[] = [];
	let viewMode: DcsViewMode | undefined;
	let userSettingID: string | undefined;
	let userSettingPresentation: DcsLocalStringValueDto | undefined;
	const unknownXml: string[] = [];

	if (!selEl.selfClosing) {
		for (const ch of scanDirectXmlChildren(xml, selEl.openTagEnd, selEl.closeTagStart)) {
			switch (ch.localName) {
				case 'item':
				case 'items':
					items.push(parseSelectedFieldItem(xml, ch));
					break;
				case 'viewMode':
					viewMode = getElementInnerText(xml, ch).trim();
					break;
				case 'userSettingID':
					userSettingID = getElementInnerText(xml, ch).trim();
					break;
				case 'userSettingPresentation':
					userSettingPresentation = parseLocalStringValue(xml, ch);
					break;
				default:
					unknownXml.push(getElementRawXml(xml, ch));
					break;
			}
		}
	}

	return {
		items,
		...(viewMode ? { viewMode } : {}),
		...(userSettingID ? { userSettingID } : {}),
		...(userSettingPresentation ? { userSettingPresentation } : {}),
		...(unknownXml.length > 0 ? { unknownXml } : {}),
	};
}

function parseOrderItem(xml: string, itemEl: XmlElementSlice): OrderItemDto {
	const attrs = parseXmlAttributes(itemEl.attrsText);
	const xsiType = stripNsPrefix(getXsiType(attrs) ?? '');
	const children = itemEl.selfClosing ? [] : scanDirectXmlChildren(xml, itemEl.openTagEnd, itemEl.closeTagStart);

	if (xsiType === 'OrderItemAuto') {
		let use: boolean | undefined;
		const unknownXml: string[] = [];
		for (const ch of children) {
			if (ch.localName === 'use') {
				use = getElementInnerText(xml, ch).trim() !== 'false';
			} else {
				unknownXml.push(getElementRawXml(xml, ch));
			}
		}
		return {
			kind: 'auto',
			...(use === false ? { use: false } : {}),
			...(unknownXml.length > 0 ? { unknownXml } : {}),
		};
	}

	let use: boolean | undefined;
	let field = '';
	let orderType: DcsSortDirection = 'Asc';
	let viewMode: DcsViewMode | undefined;
	const unknownXml: string[] = [];

	for (const ch of children) {
		switch (ch.localName) {
			case 'use':
				use = getElementInnerText(xml, ch).trim() !== 'false';
				break;
			case 'field':
				field = getElementInnerText(xml, ch).trim();
				break;
			case 'orderType': {
				const raw = getElementInnerText(xml, ch).trim();
				orderType = raw === 'Desc' ? 'Desc' : 'Asc';
				break;
			}
			case 'viewMode':
				viewMode = getElementInnerText(xml, ch).trim();
				break;
			default:
				unknownXml.push(getElementRawXml(xml, ch));
				break;
		}
	}

	return {
		kind: 'field',
		...(use === false ? { use: false } : {}),
		field,
		orderType,
		...(viewMode ? { viewMode } : {}),
		...(unknownXml.length > 0 ? { unknownXml } : {}),
	};
}

function parseOrderSection(xml: string, orderEl: XmlElementSlice): OrderSectionDto {
	const items: OrderItemDto[] = [];
	let viewMode: DcsViewMode | undefined;
	let userSettingID: string | undefined;
	let userSettingPresentation: DcsLocalStringValueDto | undefined;
	const unknownXml: string[] = [];

	if (!orderEl.selfClosing) {
		for (const ch of scanDirectXmlChildren(xml, orderEl.openTagEnd, orderEl.closeTagStart)) {
			switch (ch.localName) {
				case 'item':
				case 'items':
					items.push(parseOrderItem(xml, ch));
					break;
				case 'viewMode':
					viewMode = getElementInnerText(xml, ch).trim();
					break;
				case 'userSettingID':
					userSettingID = getElementInnerText(xml, ch).trim();
					break;
				case 'userSettingPresentation':
					userSettingPresentation = parseLocalStringValue(xml, ch);
					break;
				default:
					unknownXml.push(getElementRawXml(xml, ch));
					break;
			}
		}
	}

	return {
		items,
		...(viewMode ? { viewMode } : {}),
		...(userSettingID ? { userSettingID } : {}),
		...(userSettingPresentation ? { userSettingPresentation } : {}),
		...(unknownXml.length > 0 ? { unknownXml } : {}),
	};
}

function parseGroupFieldItem(xml: string, itemEl: XmlElementSlice): GroupFieldItemDto {
	const attrs = parseXmlAttributes(itemEl.attrsText);
	const xsiType = stripNsPrefix(getXsiType(attrs) ?? '');
	const children = itemEl.selfClosing ? [] : scanDirectXmlChildren(xml, itemEl.openTagEnd, itemEl.closeTagStart);

	if (xsiType === 'GroupItemAuto') {
		let use: boolean | undefined;
		const unknownXml: string[] = [];
		for (const ch of children) {
			if (ch.localName === 'use') {
				use = getElementInnerText(xml, ch).trim() !== 'false';
			} else {
				unknownXml.push(getElementRawXml(xml, ch));
			}
		}
		return {
			kind: 'auto',
			...(use === false ? { use: false } : {}),
			...(unknownXml.length > 0 ? { unknownXml } : {}),
		};
	}

	let use: boolean | undefined;
	let field = '';
	let groupType: DcsGroupType = 'Items';
	let periodAdditionType: string | undefined;
	let periodAdditionBegin: DcsValueDto | undefined;
	let periodAdditionEnd: DcsValueDto | undefined;
	const unknownXml: string[] = [];

	for (const ch of children) {
		switch (ch.localName) {
			case 'use':
				use = getElementInnerText(xml, ch).trim() !== 'false';
				break;
			case 'field':
				field = getElementInnerText(xml, ch).trim();
				break;
			case 'groupType':
				groupType = getElementInnerText(xml, ch).trim() || 'Items';
				break;
			case 'periodAdditionType':
				periodAdditionType = getElementInnerText(xml, ch).trim();
				break;
			case 'periodAdditionBegin':
				periodAdditionBegin = parseDcsValue(xml, ch);
				break;
			case 'periodAdditionEnd':
				periodAdditionEnd = parseDcsValue(xml, ch);
				break;
			default:
				unknownXml.push(getElementRawXml(xml, ch));
				break;
		}
	}

	return {
		kind: 'field',
		...(use === false ? { use: false } : {}),
		field,
		groupType,
		...(periodAdditionType !== undefined ? { periodAdditionType } : {}),
		...(periodAdditionBegin !== undefined ? { periodAdditionBegin } : {}),
		...(periodAdditionEnd !== undefined ? { periodAdditionEnd } : {}),
		...(unknownXml.length > 0 ? { unknownXml } : {}),
	};
}

function parseStructureItem(xml: string, itemEl: XmlElementSlice): StructureItemDto {
	const attrs = parseXmlAttributes(itemEl.attrsText);
	const xsiType = getXsiType(attrs) ?? '';
	const localType = stripNsPrefix(xsiType);

	if (localType !== 'StructureItemGroup' && localType !== 'DataCompositionGroup') {
		return {
			kind: 'raw',
			...(xsiType ? { xsiType } : {}),
			rawXml: getElementRawXml(xml, itemEl),
		};
	}

	let use: boolean | undefined;
	let name: string | undefined;
	const groupItems: GroupFieldItemDto[] = [];
	let filter: DcsFilterSectionDto | undefined;
	let order: OrderSectionDto | undefined;
	let selection: SelectionSectionDto | undefined;
	let conditionalAppearance: ConditionalAppearanceDocumentDto | undefined;
	let outputParametersRawXml: string | undefined;
	const items: StructureItemDto[] = [];
	let id: string | undefined;
	let viewMode: DcsViewMode | undefined;
	let userSettingID: string | undefined;
	let userSettingPresentation: DcsLocalStringValueDto | undefined;
	let itemsViewMode: DcsViewMode | undefined;
	let itemsUserSettingID: string | undefined;
	let itemsUserSettingPresentation: DcsLocalStringValueDto | undefined;
	let groupState: string | undefined;
	const unknownXml: string[] = [];

	if (!itemEl.selfClosing) {
		for (const ch of scanDirectXmlChildren(xml, itemEl.openTagEnd, itemEl.closeTagStart)) {
			switch (ch.localName) {
				case 'use':
					use = getElementInnerText(xml, ch).trim() !== 'false';
					break;
				case 'name':
					name = getElementInnerText(xml, ch).trim();
					break;
				case 'groupItems':
					if (!ch.selfClosing) {
						for (const gEl of scanDirectXmlChildren(xml, ch.openTagEnd, ch.closeTagStart)) {
							if (gEl.localName === 'item' || gEl.localName === 'items') {
								groupItems.push(parseGroupFieldItem(xml, gEl));
							}
						}
					}
					break;
				case 'filter':
					filter = parseDcsFilterSection(xml, ch);
					break;
				case 'order':
					order = parseOrderSection(xml, ch);
					break;
				case 'selection':
					selection = parseSelectionSection(xml, ch);
					break;
				case 'conditionalAppearance':
					conditionalAppearance = parseConditionalAppearanceElement(xml, ch, 'inline');
					break;
				case 'outputParameters':
					outputParametersRawXml = getElementRawXml(xml, ch);
					break;
				case 'item':
				case 'items':
					items.push(parseStructureItem(xml, ch));
					break;
				case 'id':
					id = getElementInnerText(xml, ch).trim();
					break;
				case 'viewMode':
					viewMode = getElementInnerText(xml, ch).trim();
					break;
				case 'userSettingID':
					userSettingID = getElementInnerText(xml, ch).trim();
					break;
				case 'userSettingPresentation':
					userSettingPresentation = parseLocalStringValue(xml, ch);
					break;
				case 'itemsViewMode':
					itemsViewMode = getElementInnerText(xml, ch).trim();
					break;
				case 'itemsUserSettingID':
					itemsUserSettingID = getElementInnerText(xml, ch).trim();
					break;
				case 'itemsUserSettingPresentation':
					itemsUserSettingPresentation = parseLocalStringValue(xml, ch);
					break;
				case 'groupState':
					groupState = getElementInnerText(xml, ch).trim();
					break;
				default:
					unknownXml.push(getElementRawXml(xml, ch));
					break;
			}
		}
	}

	return {
		kind: 'StructureItemGroup',
		...(use === false ? { use: false } : {}),
		...(name !== undefined ? { name } : {}),
		groupItems,
		...(filter ? { filter } : {}),
		...(order ? { order } : {}),
		...(selection ? { selection } : {}),
		...(conditionalAppearance ? { conditionalAppearance } : {}),
		...(outputParametersRawXml ? { outputParametersRawXml } : {}),
		...(items.length > 0 ? { items } : {}),
		...(id !== undefined ? { id } : {}),
		...(viewMode ? { viewMode } : {}),
		...(userSettingID ? { userSettingID } : {}),
		...(userSettingPresentation ? { userSettingPresentation } : {}),
		...(itemsViewMode ? { itemsViewMode } : {}),
		...(itemsUserSettingID ? { itemsUserSettingID } : {}),
		...(itemsUserSettingPresentation ? { itemsUserSettingPresentation } : {}),
		...(groupState ? { groupState } : {}),
		...(unknownXml.length > 0 ? { unknownXml } : {}),
	};
}

/** Разбирает XML корневого элемента `<Settings>` или `<listSettings>`. */
export function parseDynamicListSettingsElement(
	xml: string,
	rootEl: XmlElementSlice,
	source: 'dcss' | 'inline' = 'dcss'
): DynamicListSettingsDto {
	const rootOpenTag = xml.slice(rootEl.start, rootEl.openTagEnd);
	let userFieldsRawXml: string | undefined;
	let selection: SelectionSectionDto | undefined;
	let filter: DcsFilterSectionDto | undefined;
	let dataParametersRawXml: string | undefined;
	let order: OrderSectionDto | undefined;
	let conditionalAppearance: ConditionalAppearanceDocumentDto | undefined;
	let outputParametersRawXml: string | undefined;
	const items: StructureItemDto[] = [];
	let additionalPropertiesRawXml: string | undefined;
	let itemsViewMode: DcsViewMode | undefined;
	let itemsUserSettingID: string | undefined;
	let itemsUserSettingPresentation: DcsLocalStringValueDto | undefined;
	const unknownXml: string[] = [];

	if (!rootEl.selfClosing) {
		for (const ch of scanDirectXmlChildren(xml, rootEl.openTagEnd, rootEl.closeTagStart)) {
			switch (ch.localName) {
				case 'userFields':
					userFieldsRawXml = getElementRawXml(xml, ch);
					break;
				case 'selection':
					selection = parseSelectionSection(xml, ch);
					break;
				case 'filter':
					filter = parseDcsFilterSection(xml, ch);
					break;
				case 'dataParameters':
					dataParametersRawXml = getElementRawXml(xml, ch);
					break;
				case 'order':
					order = parseOrderSection(xml, ch);
					break;
				case 'conditionalAppearance':
					conditionalAppearance = parseConditionalAppearanceElement(xml, ch, 'inline');
					break;
				case 'outputParameters':
					outputParametersRawXml = getElementRawXml(xml, ch);
					break;
				case 'item':
				case 'items':
					items.push(parseStructureItem(xml, ch));
					break;
				case 'additionalProperties':
					additionalPropertiesRawXml = getElementRawXml(xml, ch);
					break;
				case 'itemsViewMode':
					itemsViewMode = getElementInnerText(xml, ch).trim();
					break;
				case 'itemsUserSettingID':
					itemsUserSettingID = getElementInnerText(xml, ch).trim();
					break;
				case 'itemsUserSettingPresentation':
					itemsUserSettingPresentation = parseLocalStringValue(xml, ch);
					break;
				default:
					unknownXml.push(getElementRawXml(xml, ch));
					break;
			}
		}
	}

	return {
		...(userFieldsRawXml ? { userFieldsRawXml } : {}),
		...(selection ? { selection } : {}),
		...(filter ? { filter } : {}),
		...(dataParametersRawXml ? { dataParametersRawXml } : {}),
		...(order ? { order } : {}),
		...(conditionalAppearance ? { conditionalAppearance } : {}),
		...(outputParametersRawXml ? { outputParametersRawXml } : {}),
		items,
		...(additionalPropertiesRawXml ? { additionalPropertiesRawXml } : {}),
		...(itemsViewMode ? { itemsViewMode } : {}),
		...(itemsUserSettingID ? { itemsUserSettingID } : {}),
		...(itemsUserSettingPresentation ? { itemsUserSettingPresentation } : {}),
		...(source === 'dcss' && !rootEl.selfClosing ? { rootOpenTag } : {}),
		...(unknownXml.length > 0 ? { unknownXml } : {}),
		source,
	};
}

/** Разбирает файл `ListSettings.dcss`. */
export function parseDynamicListSettingsXml(dcssXml: string): DynamicListSettingsDto {
	const top = scanDirectXmlChildren(dcssXml, 0, dcssXml.length);
	const root = top.find((el) => el.localName === 'Settings' || el.localName === 'listSettings');
	if (!root) {
		return { items: [], source: 'none' };
	}
	return parseDynamicListSettingsElement(dcssXml, root, 'dcss');
}

/** Fallback: разбирает встроенный `<listSettings>` внутри `<extInfo xsi:type="form:DynamicListExtInfo">` (или корня `Form.form`). */
export function parseInlineDynamicListSettings(scopeBlockXml: string): DynamicListSettingsDto | undefined {
	const top = scanDirectXmlChildren(scopeBlockXml, 0, scopeBlockXml.length);
	const findListSettings = (children: readonly XmlElementSlice[]): XmlElementSlice | undefined => {
		for (const ch of children) {
			if (ch.localName === 'listSettings') {
				return ch;
			}
			if (!ch.selfClosing && (ch.localName === 'Form' || ch.localName === 'extInfo' || ch.localName === 'attributes')) {
				const nested = findListSettings(scanDirectXmlChildren(scopeBlockXml, ch.openTagEnd, ch.closeTagStart));
				if (nested) {
					return nested;
				}
			}
		}
		return undefined;
	};
	const el = findListSettings(top);
	if (!el) {
		return undefined;
	}
	return parseDynamicListSettingsElement(scopeBlockXml, el, 'inline');
}

function serializeSelectedFieldTitle(
	item: { readonly title?: DcsLocalStringValueDto; readonly titleFormat?: 'lwsTitle' | 'title' },
	indent: string,
	eol: string
): string {
	if (!item.title) {
		return '';
	}
	if (item.titleFormat === 'lwsTitle' || (item.title.items && item.title.items.length > 0)) {
		const items =
			item.title.items && item.title.items.length > 0
				? item.title.items
				: item.title.text
					? [{ lang: 'ru', content: item.title.text }]
					: [];
		if (items.length === 0) {
			return '';
		}
		const lines = [`${indent}<lwsTitle>`];
		for (const loc of items) {
			lines.push(`${indent}\t<v8:item>`);
			lines.push(`${indent}\t\t<v8:lang>${escapeXmlText(loc.lang)}</v8:lang>`);
			lines.push(`${indent}\t\t<v8:content>${escapeXmlText(loc.content)}</v8:content>`);
			lines.push(`${indent}\t</v8:item>`);
		}
		lines.push(`${indent}</lwsTitle>`);
		return lines.join(eol);
	}
	if (!item.title.text) {
		return '';
	}
	return `${indent}<title>${escapeXmlText(item.title.text)}</title>`;
}

function serializeSelectedFieldItem(item: SelectedFieldItemDto, indent: string, eol: string): string {
	const sub = `${indent}\t`;
	if (item.kind === 'auto') {
		const hasUnknown = Boolean(item.unknownXml?.length);
		if (item.use !== false && !hasUnknown) {
			return `${indent}<item xsi:type="SelectedItemAuto"/>`;
		}
		const lines = [
			`${indent}<item xsi:type="SelectedItemAuto">`,
			...(item.use === false ? [`${sub}<use>false</use>`] : []),
			...(item.unknownXml ?? []).map((raw) => reindentBlock(raw, sub, eol)),
			`${indent}</item>`,
		];
		return lines.join(eol);
	}

	if (item.kind === 'folder') {
		const lines = [`${indent}<item xsi:type="SelectedItemFolder">`];
		if (item.use === false) {
			lines.push(`${sub}<use>false</use>`);
		}
		if (item.field !== undefined) {
			lines.push(`${sub}<field>${escapeXmlText(item.field)}</field>`);
		}
		const titleXml = serializeSelectedFieldTitle(item, sub, eol);
		if (titleXml) {
			lines.push(titleXml);
		}
		for (const nested of item.items) {
			lines.push(serializeSelectedFieldItem(nested, sub, eol));
		}
		if (item.placement) {
			lines.push(`${sub}<placement>${escapeXmlText(item.placement)}</placement>`);
		}
		if (item.viewMode && item.viewMode !== 'QuickAccess') {
			lines.push(`${sub}<viewMode>${escapeXmlText(item.viewMode)}</viewMode>`);
		}
		for (const raw of item.unknownXml ?? []) {
			lines.push(reindentBlock(raw, sub, eol));
		}
		lines.push(`${indent}</item>`);
		return lines.join(eol);
	}

	const lines = [
		`${indent}<item xsi:type="SelectedItemField">`,
		...(item.use === false ? [`${sub}<use>false</use>`] : []),
		`${sub}<field>${escapeXmlText(item.field)}</field>`,
	];
	const titleXml = serializeSelectedFieldTitle(item, sub, eol);
	if (titleXml) {
		lines.push(titleXml);
	}
	if (item.viewMode && item.viewMode !== 'QuickAccess') {
		lines.push(`${sub}<viewMode>${escapeXmlText(item.viewMode)}</viewMode>`);
	}
	for (const raw of item.unknownXml ?? []) {
		lines.push(reindentBlock(raw, sub, eol));
	}
	lines.push(`${indent}</item>`);
	return lines.join(eol);
}

function serializeSelectionSection(selection: SelectionSectionDto | undefined, indent: string, eol: string): string {
	if (!selection) {
		return '';
	}
	const hasMeta =
		Boolean(selection.viewMode && selection.viewMode !== 'QuickAccess') ||
		Boolean(selection.userSettingID) ||
		Boolean(selection.userSettingPresentation?.text || selection.userSettingPresentation?.items?.length) ||
		Boolean(selection.unknownXml?.length);
	if (selection.items.length === 0 && !hasMeta) {
		return '';
	}
	const sub = `${indent}\t`;
	const lines = [`${indent}<selection>`];
	for (const item of selection.items) {
		lines.push(serializeSelectedFieldItem(item, sub, eol));
	}
	if (selection.viewMode && selection.viewMode !== 'QuickAccess') {
		lines.push(`${sub}<viewMode>${escapeXmlText(selection.viewMode)}</viewMode>`);
	}
	if (selection.userSettingID) {
		lines.push(`${sub}<userSettingID>${escapeXmlText(selection.userSettingID)}</userSettingID>`);
	}
	if (selection.userSettingPresentation) {
		const usp = serializeLocalStringElement('userSettingPresentation', selection.userSettingPresentation, sub, eol, true);
		if (usp) {
			lines.push(usp);
		}
	}
	for (const raw of selection.unknownXml ?? []) {
		lines.push(reindentBlock(raw, sub, eol));
	}
	lines.push(`${indent}</selection>`);
	return lines.join(eol);
}

function serializeOrderItem(item: OrderItemDto, indent: string, eol: string): string {
	const sub = `${indent}\t`;
	if (item.kind === 'auto') {
		const hasUnknown = Boolean(item.unknownXml?.length);
		if (item.use !== false && !hasUnknown) {
			return `${indent}<item xsi:type="OrderItemAuto"/>`;
		}
		const lines = [
			`${indent}<item xsi:type="OrderItemAuto">`,
			...(item.use === false ? [`${sub}<use>false</use>`] : []),
			...(item.unknownXml ?? []).map((raw) => reindentBlock(raw, sub, eol)),
			`${indent}</item>`,
		];
		return lines.join(eol);
	}

	const lines = [
		`${indent}<item xsi:type="OrderItemField">`,
		...(item.use === false ? [`${sub}<use>false</use>`] : []),
		`${sub}<field>${escapeXmlText(item.field)}</field>`,
		`${sub}<orderType>${escapeXmlText(item.orderType)}</orderType>`,
	];
	if (item.viewMode && item.viewMode !== 'QuickAccess') {
		lines.push(`${sub}<viewMode>${escapeXmlText(item.viewMode)}</viewMode>`);
	}
	for (const raw of item.unknownXml ?? []) {
		lines.push(reindentBlock(raw, sub, eol));
	}
	lines.push(`${indent}</item>`);
	return lines.join(eol);
}

function serializeOrderSection(order: OrderSectionDto | undefined, indent: string, eol: string): string {
	if (!order) {
		return '';
	}
	const hasMeta =
		Boolean(order.viewMode && order.viewMode !== 'QuickAccess') ||
		Boolean(order.userSettingID) ||
		Boolean(order.userSettingPresentation?.text || order.userSettingPresentation?.items?.length) ||
		Boolean(order.unknownXml?.length);
	if (order.items.length === 0 && !hasMeta) {
		return '';
	}
	const sub = `${indent}\t`;
	const lines = [`${indent}<order>`];
	for (const item of order.items) {
		lines.push(serializeOrderItem(item, sub, eol));
	}
	if (order.viewMode && order.viewMode !== 'QuickAccess') {
		lines.push(`${sub}<viewMode>${escapeXmlText(order.viewMode)}</viewMode>`);
	}
	if (order.userSettingID) {
		lines.push(`${sub}<userSettingID>${escapeXmlText(order.userSettingID)}</userSettingID>`);
	}
	if (order.userSettingPresentation) {
		const usp = serializeLocalStringElement('userSettingPresentation', order.userSettingPresentation, sub, eol, true);
		if (usp) {
			lines.push(usp);
		}
	}
	for (const raw of order.unknownXml ?? []) {
		lines.push(reindentBlock(raw, sub, eol));
	}
	lines.push(`${indent}</order>`);
	return lines.join(eol);
}

function serializeGroupFieldItem(item: GroupFieldItemDto, indent: string, eol: string): string {
	const sub = `${indent}\t`;
	if (item.kind === 'auto') {
		const hasUnknown = Boolean(item.unknownXml?.length);
		if (item.use !== false && !hasUnknown) {
			return `${indent}<item xsi:type="GroupItemAuto"/>`;
		}
		const lines = [
			`${indent}<item xsi:type="GroupItemAuto">`,
			...(item.use === false ? [`${sub}<use>false</use>`] : []),
			...(item.unknownXml ?? []).map((raw) => reindentBlock(raw, sub, eol)),
			`${indent}</item>`,
		];
		return lines.join(eol);
	}

	const lines = [
		`${indent}<item xsi:type="GroupItemField">`,
		...(item.use === false ? [`${sub}<use>false</use>`] : []),
		`${sub}<field>${escapeXmlText(item.field)}</field>`,
		`${sub}<groupType>${escapeXmlText(item.groupType)}</groupType>`,
	];
	if (item.periodAdditionType !== undefined) {
		lines.push(`${sub}<periodAdditionType>${escapeXmlText(item.periodAdditionType)}</periodAdditionType>`);
	}
	if (item.periodAdditionBegin !== undefined) {
		lines.push(serializeDcsValue('periodAdditionBegin', item.periodAdditionBegin, sub, eol));
	}
	if (item.periodAdditionEnd !== undefined) {
		lines.push(serializeDcsValue('periodAdditionEnd', item.periodAdditionEnd, sub, eol));
	}
	for (const raw of item.unknownXml ?? []) {
		lines.push(reindentBlock(raw, sub, eol));
	}
	lines.push(`${indent}</item>`);
	return lines.join(eol);
}

function serializeStructureItem(item: StructureItemDto, indent: string, eol: string): string {
	if (item.kind === 'raw') {
		return reindentBlock(item.rawXml, indent, eol);
	}

	const sub = `${indent}\t`;
	const lines = [`${indent}<item xsi:type="StructureItemGroup">`];
	if (item.use === false) {
		lines.push(`${sub}<use>false</use>`);
	}
	if (item.name !== undefined && item.name !== '') {
		lines.push(`${sub}<name>${escapeXmlText(item.name)}</name>`);
	}
	if (item.groupItems.length > 0) {
		lines.push(`${sub}<groupItems>`);
		for (const gf of item.groupItems) {
			lines.push(serializeGroupFieldItem(gf, `${sub}\t`, eol));
		}
		lines.push(`${sub}</groupItems>`);
	}
	const filterXml = serializeDcsFilterSection(item.filter, sub, eol, false);
	if (filterXml) {
		lines.push(filterXml);
	}
	const orderXml = serializeOrderSection(item.order, sub, eol);
	if (orderXml) {
		lines.push(orderXml);
	}
	const selXml = serializeSelectionSection(item.selection, sub, eol);
	if (selXml) {
		lines.push(selXml);
	}
	const caXml = serializeConditionalAppearanceSection(item.conditionalAppearance, sub, eol, false);
	if (caXml) {
		lines.push(caXml);
	}
	if (item.outputParametersRawXml) {
		lines.push(reindentBlock(item.outputParametersRawXml, sub, eol));
	}
	for (const child of item.items ?? []) {
		lines.push(serializeStructureItem(child, sub, eol));
	}
	if (item.id !== undefined && item.id !== '') {
		lines.push(`${sub}<id>${escapeXmlText(item.id)}</id>`);
	}
	if (item.viewMode && item.viewMode !== 'QuickAccess') {
		lines.push(`${sub}<viewMode>${escapeXmlText(item.viewMode)}</viewMode>`);
	}
	if (item.userSettingID) {
		lines.push(`${sub}<userSettingID>${escapeXmlText(item.userSettingID)}</userSettingID>`);
	}
	if (item.userSettingPresentation) {
		const usp = serializeLocalStringElement('userSettingPresentation', item.userSettingPresentation, sub, eol, true);
		if (usp) {
			lines.push(usp);
		}
	}
	if (item.itemsViewMode && item.itemsViewMode !== 'QuickAccess') {
		lines.push(`${sub}<itemsViewMode>${escapeXmlText(item.itemsViewMode)}</itemsViewMode>`);
	}
	if (item.itemsUserSettingID) {
		lines.push(`${sub}<itemsUserSettingID>${escapeXmlText(item.itemsUserSettingID)}</itemsUserSettingID>`);
	}
	if (item.itemsUserSettingPresentation) {
		const iusp = serializeLocalStringElement(
			'itemsUserSettingPresentation',
			item.itemsUserSettingPresentation,
			sub,
			eol,
			true
		);
		if (iusp) {
			lines.push(iusp);
		}
	}
	if (item.groupState && item.groupState !== 'Enabled') {
		lines.push(`${sub}<groupState>${escapeXmlText(item.groupState)}</groupState>`);
	}
	for (const raw of item.unknownXml ?? []) {
		lines.push(reindentBlock(raw, sub, eol));
	}
	lines.push(`${indent}</item>`);
	return lines.join(eol);
}

/** Сериализует настройки динамического списка в формат `ListSettings.dcss` со строгим порядком секций `DcsV8Serializer`. */
export function serializeDynamicListSettingsXml(
	settings: DynamicListSettingsDto,
	options?: { readonly eol?: '\n' | '\r\n' }
): string {
	const eol = options?.eol ?? '\r\n';
	const openTag = settings.rootOpenTag?.trim().startsWith('<Settings')
		? settings.rootOpenTag.trim()
		: LIST_SETTINGS_ROOT_OPEN_TAG;

	const bodyLines: string[] = [];
	// 1. <userFields>
	if (settings.userFieldsRawXml) {
		bodyLines.push(reindentBlock(settings.userFieldsRawXml, '\t', eol));
	}
	// 2. <selection>
	const selXml = serializeSelectionSection(settings.selection, '\t', eol);
	if (selXml) {
		bodyLines.push(selXml);
	}
	// 3. <filter>
	const filterXml = serializeDcsFilterSection(settings.filter, '\t', eol, false);
	if (filterXml) {
		bodyLines.push(filterXml);
	}
	// 4. <dataParameters>
	if (settings.dataParametersRawXml) {
		bodyLines.push(reindentBlock(settings.dataParametersRawXml, '\t', eol));
	}
	// 5. <order>
	const orderXml = serializeOrderSection(settings.order, '\t', eol);
	if (orderXml) {
		bodyLines.push(orderXml);
	}
	// 6. <conditionalAppearance>
	const caXml = serializeConditionalAppearanceSection(settings.conditionalAppearance, '\t', eol, false);
	if (caXml) {
		bodyLines.push(caXml);
	}
	// 7. <outputParameters>
	if (settings.outputParametersRawXml) {
		bodyLines.push(reindentBlock(settings.outputParametersRawXml, '\t', eol));
	}
	// 8. <item xsi:type="StructureItemGroup">...
	for (const item of settings.items) {
		bodyLines.push(serializeStructureItem(item, '\t', eol));
	}
	// 9. <additionalProperties>
	if (settings.additionalPropertiesRawXml) {
		bodyLines.push(reindentBlock(settings.additionalPropertiesRawXml, '\t', eol));
	}
	// 10. <itemsViewMode>, <itemsUserSettingID>, <itemsUserSettingPresentation>
	if (settings.itemsViewMode && settings.itemsViewMode !== 'QuickAccess') {
		bodyLines.push(`\t<itemsViewMode>${escapeXmlText(settings.itemsViewMode)}</itemsViewMode>`);
	}
	if (settings.itemsUserSettingID) {
		bodyLines.push(`\t<itemsUserSettingID>${escapeXmlText(settings.itemsUserSettingID)}</itemsUserSettingID>`);
	}
	if (settings.itemsUserSettingPresentation) {
		const iusp = serializeLocalStringElement(
			'itemsUserSettingPresentation',
			settings.itemsUserSettingPresentation,
			'\t',
			eol,
			true
		);
		if (iusp) {
			bodyLines.push(iusp);
		}
	}
	// 11. Unknown preserved elements
	for (const raw of settings.unknownXml ?? []) {
		bodyLines.push(reindentBlock(raw, '\t', eol));
	}

	if (bodyLines.length === 0) {
		const selfClosingOpen = openTag.endsWith('>') ? `${openTag.slice(0, -1)}/>` : openTag;
		return `<?xml version="1.0" encoding="UTF-8"?>${eol}${selfClosingOpen}${eol}`;
	}

	return [`<?xml version="1.0" encoding="UTF-8"?>`, openTag, ...bodyLines, '</Settings>'].join(eol) + eol;
}

/** Подсчитывает сводку элементов настроек динамического списка. */
export function summarizeDynamicListSettingsDto(settings: DynamicListSettingsDto | undefined): DynamicListSettingsSummaryDto {
	if (!settings) {
		return { filterCount: 0, orderCount: 0, groupCount: 0, appearanceCount: 0 };
	}
	return {
		filterCount: settings.filter?.items.length ?? 0,
		orderCount: settings.order?.items.length ?? 0,
		groupCount: settings.items.length,
		appearanceCount: settings.conditionalAppearance?.items.length ?? 0,
	};
}

/** Обновляет секции настроек динамического списка с сохранением нетронутых/сырых блоков (`userFields`, `dataParameters`, `outputParameters`, `additionalProperties`). */
export function updateDynamicListSettings(
	current: DynamicListSettingsDto,
	patch: Partial<Omit<DynamicListSettingsDto, 'source'>>
): DynamicListSettingsDto {
	return {
		...current,
		...patch,
		items: patch.items ?? current.items,
	};
}

/** Добавляет или заменяет группировку списка (`StructureItemGroup`). */
export function upsertDynamicListGroup(
	settings: DynamicListSettingsDto,
	group: StructureItemGroupDto,
	index?: number
): DynamicListSettingsDto {
	const next = [...settings.items];
	if (index !== undefined && index >= 0 && index < next.length) {
		next[index] = group;
	} else {
		next.push(group);
	}
	return { ...settings, items: next };
}

/** Удаляет группировку списка по индексу. */
export function deleteDynamicListGroup(settings: DynamicListSettingsDto, index: number): DynamicListSettingsDto {
	if (index < 0 || index >= settings.items.length) {
		return settings;
	}
	return { ...settings, items: settings.items.filter((_, idx) => idx !== index) };
}

/** Читает настройки динамического списка: сперва `Attributes/<Attr>/ExtInfo/ListSettings.dcss`, затем inline `<listSettings>`. */
export async function readDynamicListSettings(
	formPath: string,
	attrName: string,
	inlineScopeXml?: string
): Promise<{ readonly settings: DynamicListSettingsDto; readonly filePath: string; readonly exists: boolean }> {
	const dcssPath = resolveDynamicListSettingsPath(formPath, attrName);
	try {
		const raw = await fs.readFile(dcssPath, 'utf8');
		return {
			settings: parseDynamicListSettingsXml(raw),
			filePath: dcssPath,
			exists: true,
		};
	} catch (err) {
		const code = (err as NodeJS.ErrnoException)?.code;
		if (code !== 'ENOENT') {
			throw err;
		}
	}

	if (inlineScopeXml) {
		const inline = parseInlineDynamicListSettings(inlineScopeXml);
		if (inline) {
			return {
				settings: inline,
				filePath: dcssPath,
				exists: false,
			};
		}
	}

	return {
		settings: { items: [], source: 'none' },
		filePath: dcssPath,
		exists: false,
	};
}

/** Записывает `Attributes/<Attr>/ExtInfo/ListSettings.dcss`, создавая каталоги при необходимости. */
export async function writeDynamicListSettings(
	formPath: string,
	attrName: string,
	settings: DynamicListSettingsDto,
	options?: { readonly eol?: '\n' | '\r\n' }
): Promise<{ readonly filePath: string }> {
	const dcssPath = resolveDynamicListSettingsPath(formPath, attrName);
	let existingEol: '\r\n' | '\n' | undefined;
	try {
		const existing = await fs.readFile(dcssPath, 'utf8');
		existingEol = detectXmlEol(existing);
	} catch {
		existingEol = undefined;
	}
	const serialized = serializeDynamicListSettingsXml(settings, {
		eol: options?.eol ?? existingEol ?? '\r\n',
	});
	await fs.mkdir(path.dirname(dcssPath), { recursive: true });
	await fs.writeFile(dcssPath, serialized, 'utf8');
	return { filePath: dcssPath };
}
