import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';

import type {
	ConfigurationPropertiesDto,
	ExternalArtifactPropertiesDto,
	MdObjectPropertiesDto,
} from '../../features/metadata/edtMdoParser';
import {
	EDT_PRIMITIVE_TYPES,
	PRIMITIVE_TYPES,
	constToEdtLiteral,
	edtLiteralToConst,
	edtTypeToUiType,
	toPalettePropertyState,
	uiTypeToEdtType,
	withPropertyStates,
	type MetadataEditTabSpec,
} from '../../features/metadata/edtObjectFieldTypes';
import {
	EDT_CHILD_DESCRIPTORS,
	EDT_OBJECT_DESCRIPTORS,
	EDT_SECTION_TITLES_RU,
	METADATA_OBJECT_SECTION_SOURCES_BY_TYPE,
	mdObjectKindLabel,
	resolveEdtObjectDescriptor,
} from '../../features/metadata/edtObjectRegistry';
import {
	applyEditedScalars,
	applyEnumDictionary,
	applyTypeOptions,
	buildEdtChildItemTabs,
	buildEdtConfigurationTabs,
	buildEdtExternalArtifactTabs,
	buildEdtObjectTabs,
	ensureCurrentSelectValues,
	normalizeTabLayout,
	objectPaletteTabs,
	withTemplatesTab,
} from '../../features/metadata/edtObjectSchema';

function makeMinimalDto(kind: string, internalName = 'ТестовыйОбъект'): MdObjectPropertiesDto {
	const desc = resolveEdtObjectDescriptor(kind);
	const dto: Record<string, unknown> = {
		kind,
		internalName,
		synonym: 'Тестовый объект',
		comment: '',
		languageCode: 'ru',
		localStringProperties: {},
		attributes: [],
		tabularSections: [],
		enumValues: [],
		dimensions: [],
		resources: [],
		forms: [],
		commands: [],
		templates: [],
		columns: [],
		accountingFlags: [],
		extDimensionAccountingFlags: [],
		addressingAttributes: [],
		recalculations: [],
		operations: [],
		urlTemplates: [],
		channels: [],
		tables: [],
		cubes: [],
		functions: [],
		scalars: {},
		scalarMeta: {},
	};
	if (desc?.bridgeKey) {
		dto[desc.bridgeKey] = {};
	}
	return dto as unknown as MdObjectPropertiesDto;
}

describe('edtObjectRegistry & edtObjectSchema', () => {
	it('covers all 50+ metadata object descriptors and 44 localized sections', () => {
		const keys = Object.keys(EDT_OBJECT_DESCRIPTORS);
		assert.ok(keys.length >= 50, `Expected >= 50 MD descriptors, got ${keys.length}`);
		assert.equal(Object.keys(EDT_SECTION_TITLES_RU).length, 44);
		assert.equal(mdObjectKindLabel('Catalog'), 'Справочник');
		assert.ok(METADATA_OBJECT_SECTION_SOURCES_BY_TYPE.Catalog.includes('tabularSections'));

		for (const [key, desc] of Object.entries(EDT_OBJECT_DESCRIPTORS)) {
			const dto = makeMinimalDto(key, `Тест_${desc.objectType}`);
			const tabs = buildEdtObjectTabs(dto, {
				internalName: dto.internalName,
				isExtension: false,
				hasStandardAttributes: desc.hasStandardAttributes,
			});
			assert.ok(tabs.length >= 1, `Expected at least 1 tab for ${key}`);
			const allFields = tabs.flatMap((t) => t.groups.flatMap((g) => g.fields));
			assert.ok(allFields.some((f) => f.path === 'internalName'), `Expected internalName field for ${key}`);
			assert.ok(allFields.some((f) => f.path === 'synonym'), `Expected synonym field for ${key}`);
		}
	});

	it('covers all 26 child descriptors and builds child item tabs', () => {
		const childKeys = Object.keys(EDT_CHILD_DESCRIPTORS);
		assert.equal(childKeys.length, 26, `Expected 26 child descriptors, got ${childKeys.length}`);

		for (const childKind of childKeys) {
			const tabs = buildEdtChildItemTabs(childKind, {
				name: 'Реквизит1',
				synonym: 'Реквизит 1',
				comment: '',
				type: { types: ['xs:string'], stringQualifiers: { length: 50, allowedLength: 'VARIABLE' } },
				scalars: { indexing: 'DontIndex' },
			});
			assert.ok(tabs.length >= 1, `Expected tabs for child kind ${childKind}`);
			const fields = tabs.flatMap((t) => t.groups.flatMap((g) => g.fields));
			assert.ok(fields.some((f) => f.path === 'name'), `Expected name field for child ${childKind}`);
		}
	});

	it('builds Configuration tabs for both Main and CFE configurations', () => {
		const mainCfg: ConfigurationPropertiesDto = {
			name: 'МояКонфигурация',
			synonym: 'Моя конфигурация',
			languageCode: 'ru',
			localStringProperties: {},
			comment: '',
			defaultRunMode: 'MANAGED_APPLICATION',
			usePurposes: ['PLATFORM_APPLICATION'],
			usePurposeOptions: ['PLATFORM_APPLICATION', 'MOBILE_PLATFORM_APPLICATION'],
			scriptVariant: 'RUSSIAN',
			defaultRoles: [],
			managedApplicationModule: true,
			sessionModule: true,
			externalConnectionModule: false,
			briefInformation: '',
			detailedInformation: '',
			copyright: '',
			vendorInformationAddress: '',
			configurationInformationAddress: '',
			vendor: 'ООО Тест',
			version: '1.0.0.1',
			updateCatalogAddress: '',
			dataLockControlMode: 'MANAGED',
			objectAutonumerationMode: 'NOT_AUTO_FREE',
			modalityUseMode: 'DONT_USE',
			synchronousPlatformExtensionAndAddInCallUseMode: 'DONT_USE',
			interfaceCompatibilityMode: 'TAXI',
			compatibilityMode: 'VERSION_8_3_27',
			configurationExtensionCompatibilityMode: '',
			namePrefix: '',
			configurationExtensionPurpose: '',
		};
		const mainTabs = buildEdtConfigurationTabs(mainCfg, { isExtension: false });
		assert.ok(mainTabs.some((t) => t.id === 'cfg_main'));
		assert.ok(mainTabs.some((t) => t.id === 'cfg_compatibility'));

		const cfeCfg: ConfigurationPropertiesDto = {
			...mainCfg,
			name: 'РасширениеТест',
			namePrefix: 'тест_',
			configurationExtensionPurpose: 'CUSTOMIZATION',
			configurationExtensionCompatibilityMode: 'VERSION_8_3_24',
			keepMappingToExtendedConfigurationObjectsByIDs: true,
		};
		const cfeTabs = buildEdtConfigurationTabs(cfeCfg, { isExtension: true });
		const cfePaths = new Set(cfeTabs.flatMap((t) => t.groups.flatMap((g) => g.fields.map((f) => f.path))));
		assert.ok(cfePaths.has('namePrefix'));
		assert.ok(cfePaths.has('configurationExtensionPurpose'));
		assert.ok(cfePaths.has('keepMappingToExtendedConfigurationObjectsByIDs'));
	});

	it('builds ExternalReport and ExternalDataProcessor tabs', () => {
		const extArt: ExternalArtifactPropertiesDto = {
			kind: 'ExternalReport',
			name: 'ТестовыйОтчет',
			synonym: 'Тестовый отчет',
			comment: '',
			languageCode: 'ru',
			defaultForm: 'ExternalReport.ТестовыйОтчет.Form.Форма',
			help: '',
			forms: [{ name: 'Форма', formType: 'Managed', contentFile: '' }],
			templates: [{
				name: 'ОсновнаяСхемаКомпоновкиДанных',
				templateType: 'DataCompositionSchema',
				contentFile: '',
				binaryContent: false,
				templateContentKind: '',
			}],
			attributes: [],
			tabularSections: [],
			commands: [],
		};
		const tabs = buildEdtExternalArtifactTabs(extArt, {
			formNames: ['ExternalReport.ТестовыйОтчет.Form.Форма'],
			templateNames: extArt.templates.map((t) => t.name),
		});
		const allFields = tabs.flatMap((t) => t.groups.flatMap((g) => g.fields));
		assert.ok(allFields.some((f) => f.path === 'defaultForm'));
		assert.ok(tabs.some((t) => t.id === 'section_forms' || t.id === 'section_templates'));
	});

	it('supports dual primitive types, qualifier mapping, and enum normalization', () => {
		assert.ok(PRIMITIVE_TYPES.some((p) => p.value === 'xs:string'));
		assert.ok(EDT_PRIMITIVE_TYPES.some((p) => p.value === 'String'));

		const uiType = edtTypeToUiType({
			types: ['String', 'CatalogRef.Товары'],
			stringQualifiers: { length: 120, allowedLength: 'Variable' },
		});
		assert.deepEqual(uiType?.types, ['xs:string', 'cfg:CatalogRef.Товары']);
		assert.equal(uiType?.stringQualifiers?.length, 120);
		assert.equal(uiType?.stringQualifiers?.allowedLength, 'VARIABLE');

		const edtType = uiTypeToEdtType({
			types: ['xs:decimal', 'DocumentRef.Приход'],
			numberQualifiers: { digits: 15, fractionDigits: 2, allowedSign: 'NONNEGATIVE' },
		});
		assert.deepEqual(edtType.types, ['Number', 'DocumentRef.Приход']);
		assert.equal(edtType.numberQualifiers?.precision, 15);
		assert.equal(edtType.numberQualifiers?.scale, 2);
		assert.equal(edtType.numberQualifiers?.nonNegative, true);

		assert.equal(edtLiteralToConst('DontUse'), 'DONT_USE');
		assert.equal(edtLiteralToConst('Version8_3_27'), 'VERSION_8_3_27');
		assert.equal(constToEdtLiteral('DONT_USE'), 'DontUse');
		assert.equal(constToEdtLiteral('VERSION_8_3_27', 'Version8_3_24'), 'Version8_3_27');
	});

	it('applies layout normalization, enum dictionaries, type options, propertyStates, and scalar edits', () => {
		const rawTabs: MetadataEditTabSpec[] = [
			{
				id: 'custom',
				title: 'Прочее',
				groups: [
					{
						title: 'Общие',
						fields: [
							{ path: 'synonym', label: 'Синоним', control: 'text' },
							{ path: 'catalog.codeType', label: 'Тип кода', control: 'select' },
							{ path: 'constant.type', label: 'Тип', control: 'type' },
							{ path: 'catalog.hierarchical', label: 'Иерархия', control: 'check' },
						],
					},
				],
			},
		];

		let tabs = normalizeTabLayout(rawTabs);
		tabs = applyEnumDictionary(tabs, { 'catalog.codeType': ['STRING', 'NUMBER'] }, { values: { STRING: 'Строка', NUMBER: 'Число' } });
		tabs = applyTypeOptions(tabs, { Catalog: ['CatalogRef.Товары'] }, { Catalog: 'Справочник' });
		tabs = ensureCurrentSelectValues(tabs, { catalog: { codeType: 'CUSTOM_ENUM' } });
		tabs = withTemplatesTab(tabs, ['Макет1']);
		tabs = withPropertyStates(tabs, { hierarchical: 'Extended', codeType: 'Checked' }, ['synonym', 'hierarchical']);

		const flat = tabs.flatMap((t) => t.groups.flatMap((g) => g.fields));
		const hierField = flat.find((f) => f.path === 'catalog.hierarchical');
		assert.equal(hierField?.propertyState, 'Extended');
		assert.equal(hierField?.state?.changed, true);
		assert.equal(hierField?.extendable, true);

		const codeTypeField = flat.find((f) => f.path === 'catalog.codeType');
		assert.equal(codeTypeField?.propertyState, 'Checked');
		assert.equal(codeTypeField?.readonly, true);
		assert.ok(codeTypeField?.options?.some((o) => o.value === 'CUSTOM_ENUM'));
		assert.ok(toPalettePropertyState('Notify')?.label === 'предупреждение');

		const updated = applyEditedScalars(
			{ synonym: 'Старый', catalog: { codeType: 'STRING', hierarchical: false } },
			{ synonym: 'Новый', catalog: { codeType: 'NUMBER', hierarchical: true } },
			tabs,
		);
		assert.equal(updated.synonym, 'Новый');
		assert.equal((updated.catalog as Record<string, unknown>).hierarchical, true);
		assert.equal((updated.catalog as Record<string, unknown>).codeType, 'STRING');

		const paletteTabs = objectPaletteTabs(makeMinimalDto('catalog', 'Товары'), undefined, 'Товары', undefined);
		assert.ok(paletteTabs.length >= 1);
	});

	it('builds CommonTemplate tab with 10 TemplateType options & openTemplate and template child tabs with DCS action', () => {
		const ctDto = makeMinimalDto('commonTemplate', 'ОбщийМакет1');
		(ctDto.scalars as Record<string, unknown>).templateType = 'SPREADSHEET_DOCUMENT';
		const ctTabs = buildEdtObjectTabs(ctDto, { internalName: 'ОбщийМакет1' });
		const ctFields = ctTabs.flatMap((t) => t.groups.flatMap((g) => g.fields));
		const ttField = ctFields.find((f) => f.path === 'scalars.templateType');
		assert.ok(ttField, 'CommonTemplate must have scalars.templateType field');
		assert.equal(ttField.options?.length, 10);
		assert.ok(ttField.options?.some((o) => o.value === 'DATA_COMPOSITION_APPEARANCE_TEMPLATE'));
		assert.ok(ctFields.some((f) => f.path === 'openTemplate' && f.control === 'action'));

		const childTabs = buildEdtChildItemTabs(
			'template',
			{ name: 'ОсновнаяСКД', templateType: 'DATA_COMPOSITION_SCHEMA', isMainDataCompositionSchema: true },
			{ ownerKind: 'Report', ownerName: 'Продажи' },
		);
		const childFields = childTabs.flatMap((t) => t.groups.flatMap((g) => g.fields));
		const childTt = childFields.find((f) => f.path === 'templateType');
		assert.equal(childTt?.options?.length, 10);
		assert.ok(childFields.some((f) => f.path === 'openTemplate' && f.control === 'action'));
		assert.ok(childFields.some((f) => f.path === 'isMainDataCompositionSchema'));
		assert.ok(childFields.some((f) => f.path === 'setMainDataCompositionSchema' && f.control === 'action'));
	});
});
