import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';

import type { MdObjectPropertiesDto } from '../../features/metadata/edtMdoParser';
import { getEdtObjectEnums } from '../../features/metadata/edtEnumCatalog';
import type { MetadataEditField, MetadataEditTabSpec } from '../../features/metadata/edtObjectFieldTypes';
import { buildEdtConfigurationTabs, buildEdtObjectTabs } from '../../features/metadata/edtObjectSchema';
import { evaluateEdtObjectRules, validateEdtObject } from '../../features/metadata/edtObjectRules';

function findField(tabs: readonly MetadataEditTabSpec[], tailOrPath: string): MetadataEditField | undefined {
	for (const tab of tabs) {
		for (const group of tab.groups) {
			for (const field of group.fields) {
				if (field.path === tailOrPath || field.path.endsWith(`.${tailOrPath}`)) {
					return field;
				}
			}
		}
	}
	return undefined;
}

function makeDto(kind: string, internalName: string, bridgeKey?: string, bridgeData: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): MdObjectPropertiesDto {
	const base: Record<string, unknown> = {
		kind,
		internalName,
		synonym: internalName,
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
		scalars: { ...bridgeData },
		scalarMeta: {},
		...extra,
	};
	if (bridgeKey) {
		base[bridgeKey] = { ...bridgeData };
	}
	return base as unknown as MdObjectPropertiesDto;
}

describe('edtObjectRules & validateEdtObject', () => {
	it('evaluates Catalog rules for codeType, hierarchy, mobile mode, and 8.5 auxiliary forms', () => {
		const dto = makeDto('catalog', 'Номенклатура', 'catalog', {
			codeType: 'NUMBER',
			codeLength: 9,
			hierarchical: false,
			limitLevelCount: false,
			choiceMode: 'FROM_FORM',
		});
		const tabs = buildEdtObjectTabs(dto, { internalName: 'Номенклатура', enums: getEdtObjectEnums() });

		const r83 = evaluateEdtObjectRules(dto, tabs, { v8Version: '8.3.27', isMobileApplicationOnly: true });
		assert.equal(findField(r83, 'codeAllowedLength')?.enabled, false);
		assert.equal(findField(r83, 'hierarchyType')?.enabled, false);
		assert.equal(findField(r83, 'quickChoice')?.enabled, false);
		assert.equal(findField(r83, 'createOnInput')?.enabled, false);
		assert.equal(findField(r83, 'auxiliaryObjectForm'), undefined);

		const r85 = evaluateEdtObjectRules(dto, tabs, { v8Version: '8.5.1', interfaceCompatibilityMode: 'Version8_5Taxi' });
		assert.ok(findField(r85, 'auxiliaryObjectForm'), 'Expected auxiliaryObjectForm visible on 8.5.1 + Version8_5Taxi');
	});

	it('evaluates Document posting and numbering rules', () => {
		const dto = makeDto('document', 'Реализация', 'document', {
			numberType: 'NUMBER',
			numberLength: 0,
			posting: 'DENY',
			dataHistory: 'DONT_USE',
		});
		const tabs = buildEdtObjectTabs(dto, { internalName: 'Реализация', enums: getEdtObjectEnums() });
		const evaluated = evaluateEdtObjectRules(dto, tabs, { v8Version: '8.3.14' });
		assert.equal(findField(evaluated, 'numberPeriodicity')?.enabled, false);
		assert.equal(findField(evaluated, 'realTimePosting')?.enabled, false);
		assert.equal(findField(evaluated, 'dataHistory'), undefined);
		assert.equal(findField(evaluated, 'updateDataHistoryImmediatelyAfterWrite'), undefined);
		assert.equal(findField(evaluated, 'executeAfterWriteDataHistoryVersionProcessing'), undefined);

		const evaluatedDontUse = evaluateEdtObjectRules(dto, tabs, { v8Version: '8.3.27' });
		assert.ok(findField(evaluatedDontUse, 'dataHistory'));
		assert.equal(findField(evaluatedDontUse, 'updateDataHistoryImmediatelyAfterWrite')?.enabled, false);
		assert.equal(findField(evaluatedDontUse, 'executeAfterWriteDataHistoryVersionProcessing')?.enabled, false);
	});

	it('evaluates CommonAttribute separation, type, and multi-edit rules', () => {
		const dtoDontUse = makeDto('commonAttribute', 'ОбластьДанных', 'commonAttribute', {
			dataSeparation: 'DONT_USE',
			type: { types: ['xs:string'], stringQualifiers: { length: 0, allowedLength: 'VARIABLE' } },
		});
		const tabs = buildEdtObjectTabs(dtoDontUse, { internalName: 'ОбластьДанных', enums: getEdtObjectEnums() });
		const evalDontUse = evaluateEdtObjectRules(dtoDontUse, tabs, { v8Version: '8.3.9', hasManyEditingObjects: true });
		assert.equal(findField(evalDontUse, 'dataSeparationUse'), undefined);
		assert.equal(findField(evalDontUse, 'configurationExtensionsSeparation'), undefined);
		assert.equal(findField(evalDontUse, 'indexing')?.enabled, false);

		const dtoSeparate = makeDto('commonAttribute', 'ОбластьДанных', 'commonAttribute', {
			dataSeparation: 'SEPARATE',
			type: { types: ['xs:decimal'] },
		});
		const evalSep = evaluateEdtObjectRules(dtoSeparate, tabs, { v8Version: '8.3.24', compatibilityMode: '8.3.9' });
		assert.equal(findField(evalSep, 'indexing')?.enabled, false);
		assert.equal(findField(evalSep, 'configurationExtensionsSeparation')?.enabled, false);
	});

	it('evaluates Charts (Accounts, CharacteristicTypes, CalculationTypes) rules', () => {
		const accDto = makeDto('chartOfAccounts', 'Хозрасчетный', 'chartOfAccounts', {
			codeLength: 0,
			choiceMode: 'FROM_FORM',
			extDimensionTypes: '',
		});
		const accTabs = evaluateEdtObjectRules(
			accDto,
			buildEdtObjectTabs(accDto, { internalName: 'Хозрасчетный', enums: getEdtObjectEnums() }),
			{ v8Version: '8.3.27' },
		);
		assert.equal(findField(accTabs, 'maxExtDimensionCount')?.enabled, false);
		assert.equal(findField(accTabs, 'autoOrderByCode')?.enabled, false);
		assert.equal(findField(accTabs, 'quickChoice')?.enabled, false);

		const charDto = makeDto('chartOfCharacteristicTypes', 'ВидыСубконто', 'chartOfCharacteristicTypes', {
			hierarchical: false,
			codeType: 'NUMBER',
			type: { types: ['xs:boolean'] },
		});
		const charTabs = evaluateEdtObjectRules(
			charDto,
			buildEdtObjectTabs(charDto, { internalName: 'ВидыСубконто', enums: getEdtObjectEnums() }),
			{ v8Version: '8.3.27' },
		);
		assert.equal(findField(charTabs, 'foldersOnTop')?.enabled, false);
		assert.equal(findField(charTabs, 'codeAllowedLength')?.enabled, false);

		const calcDto = makeDto('chartOfCalculationTypes', 'ОсновныеНачисления', 'chartOfCalculationTypes', {
			codeLength: 5,
			codeType: 'NUMBER',
			dependenceOnCalculationTypes: 'DONT_USE',
		});
		const calcTabs = evaluateEdtObjectRules(
			calcDto,
			buildEdtObjectTabs(calcDto, { internalName: 'ОсновныеНачисления', enums: getEdtObjectEnums() }),
			{ v8Version: '8.3.27' },
		);
		assert.equal(findField(calcTabs, 'codeAllowedLength')?.enabled, false);
		assert.equal(findField(calcTabs, 'baseCalculationTypes')?.enabled, false);
	});

	it('evaluates all 4 Register types and ExchangePlan rules', () => {
		const infoReg = makeDto('informationRegister', 'ЦеныНоменклатуры', 'register', {
			informationRegisterPeriodicity: 'NONPERIODICAL',
		});
		const infoTabs = evaluateEdtObjectRules(
			infoReg,
			buildEdtObjectTabs(infoReg, { internalName: 'ЦеныНоменклатуры', enums: getEdtObjectEnums() }),
			{ v8Version: '8.3.27' },
		);
		assert.equal(findField(infoTabs, 'mainFilterOnPeriod')?.enabled, false);

		const accumReg = makeDto('accumulationRegister', 'ОстаткиТоваров', 'register', {
			registerType: 'BALANCE',
		});
		const accumTabs = evaluateEdtObjectRules(
			accumReg,
			buildEdtObjectTabs(accumReg, { internalName: 'ОстаткиТоваров', enums: getEdtObjectEnums() }),
			{ v8Version: '8.3.27' },
		);
		assert.equal(findField(accumTabs, 'aggregates'), undefined);

		const accReg = makeDto('accountingRegister', 'ХозрасчетныйРегистр', 'register', {
			chartOfAccounts: '',
		});
		const accRegTabs = evaluateEdtObjectRules(
			accReg,
			buildEdtObjectTabs(accReg, { internalName: 'ХозрасчетныйРегистр', enums: getEdtObjectEnums() }),
			{ v8Version: '8.3.27' },
		);
		assert.equal(findField(accRegTabs, 'correspondence')?.enabled, false);

		const calcReg = makeDto('calculationRegister', 'Начисления', 'register', {
			actionPeriod: false,
		});
		const calcRegTabs = evaluateEdtObjectRules(
			calcReg,
			buildEdtObjectTabs(calcReg, { internalName: 'Начисления', enums: getEdtObjectEnums() }),
			{ v8Version: '8.3.27' },
		);
		assert.equal(findField(calcRegTabs, 'schedule')?.enabled, false);

		const exPlan = makeDto('exchangePlan', 'ОбменСайтом', 'exchangePlan', {
			distributedInfoBase: false,
			choiceMode: 'FROM_FORM',
		});
		const exTabs8324 = evaluateEdtObjectRules(
			exPlan,
			buildEdtObjectTabs(exPlan, { internalName: 'ОбменСайтом', enums: getEdtObjectEnums() }),
			{ v8Version: '8.3.24' },
		);
		assert.equal(findField(exTabs8324, 'includeConfigurationExtensions')?.enabled, false);
		assert.equal(findField(exTabs8324, 'quickChoice')?.enabled, false);

		const exTabs8310 = evaluateEdtObjectRules(
			exPlan,
			buildEdtObjectTabs(exPlan, { internalName: 'ОбменСайтом', enums: getEdtObjectEnums() }),
			{ v8Version: '8.3.10' },
		);
		assert.equal(findField(exTabs8310, 'includeConfigurationExtensions'), undefined);
	});

	it('evaluates Configuration (8.3 vs 8.5 & CFE defaultStyle) and CommonModule rules', () => {
		const cfgDto = {
			name: 'Расширение',
			synonym: 'Расширение',
			languageCode: 'ru',
			localStringProperties: {},
			comment: '',
			defaultRunMode: 'MANAGED_APPLICATION',
			usePurposes: ['PLATFORM_APPLICATION'],
			usePurposeOptions: ['PLATFORM_APPLICATION'],
			scriptVariant: 'RUSSIAN',
			defaultRoles: [],
			managedApplicationModule: true,
			sessionModule: false,
			externalConnectionModule: false,
			briefInformation: '',
			detailedInformation: '',
			copyright: '',
			vendorInformationAddress: '',
			configurationInformationAddress: '',
			vendor: '',
			version: '1.0',
			updateCatalogAddress: '',
			dataLockControlMode: 'MANAGED',
			objectAutonumerationMode: 'NOT_AUTO_FREE',
			modalityUseMode: 'DONT_USE',
			synchronousPlatformExtensionAndAddInCallUseMode: 'DONT_USE',
			interfaceCompatibilityMode: 'TAXI',
			compatibilityMode: 'VERSION_8_3_12',
			configurationExtensionCompatibilityMode: 'VERSION_8_3_12',
			namePrefix: 'аги_',
			configurationExtensionPurpose: 'CUSTOMIZATION',
			defaultStyle: 'Style.Основной',
		};
		const cfgTabs = buildEdtConfigurationTabs(cfgDto, { isExtension: true, enums: getEdtObjectEnums() });
		const evalCfg = evaluateEdtObjectRules(
			{ ...cfgDto, objectType: 'Configuration' },
			cfgTabs,
			{ v8Version: '8.3.12', compatibilityMode: '8.3.12', isExtension: true, isMobileApplicationOnly: true },
		);
		assert.equal(findField(evalCfg, 'interfaceCompatibilityMode')?.enabled, false);
		assert.equal(findField(evalCfg, 'clientApplicationTheme')?.enabled, false);
		assert.equal(findField(evalCfg, 'mainClientApplicationWindowInterfaceVariant')?.enabled, false);
		assert.equal(findField(evalCfg, 'clientApplicationWindowsOpenVariant')?.enabled, false);
		assert.equal(findField(evalCfg, 'version85InterfaceMigrationMode')?.enabled, false);
		assert.equal(findField(evalCfg, 'externalConnectionModule')?.enabled, false);
		assert.equal(findField(evalCfg, 'defaultStyle')?.enabled, false);

		const evalCfg85 = evaluateEdtObjectRules(
			{ ...cfgDto, objectType: 'Configuration', interfaceCompatibilityMode: 'Version8_5Taxi' },
			cfgTabs,
			{ v8Version: '8.5.1', interfaceCompatibilityMode: 'Version8_5Taxi' },
		);
		assert.equal(findField(evalCfg85, 'clientApplicationTheme')?.enabled, true);
		assert.equal(findField(evalCfg85, 'version85InterfaceMigrationMode')?.enabled, true);

		const cmDto = makeDto('commonModule', 'МойМодуль', 'commonModule', {
			server: false,
			serverCall: true,
			global: false,
			clientManagedApplication: true,
			privileged: true,
		});
		const cmTabs = evaluateEdtObjectRules(
			cmDto,
			buildEdtObjectTabs(cmDto, { internalName: 'МойМодуль' }),
			{ v8Version: '8.3.27', isExtension: true },
		);
		assert.equal(findField(cmTabs, 'serverCall')?.enabled, false);
		assert.equal(findField(cmTabs, 'privileged')?.enabled, false);
	});

	it('evaluates Adopted/CFE propertyStates, filterModifiedOnly, locked support, and live validations', () => {
		const adoptedDto = makeDto(
			'catalog',
			'Товары',
			'catalog',
			{ hierarchical: true, codeLength: 11 },
			{
				objectBelonging: 'Adopted',
				propertyStates: { hierarchical: 'Extended', codeLength: 'Checked' },
				extendableProperties: ['hierarchical', 'codeLength'],
			},
		);
		const rawTabs = buildEdtObjectTabs(adoptedDto, {
			internalName: 'Товары',
			isExtension: true,
			enums: getEdtObjectEnums(),
		});

		const filtered = evaluateEdtObjectRules(adoptedDto, rawTabs, {
			isExtension: true,
			filterModifiedOnly: true,
		});
		const hierField = findField(filtered, 'hierarchical');
		assert.equal(hierField?.propertyState, 'Extended');
		assert.equal(findField(filtered, 'codeLength'), undefined, 'Unmodified Checked field should be hidden when filterModifiedOnly=true');

		const locked = evaluateEdtObjectRules(adoptedDto, rawTabs, { objectSupport: 'locked' });
		assert.equal(findField(locked, 'synonym')?.readonly, true);

		const baseCatalog = makeDto('catalog', 'Товары', 'catalog', { hierarchical: false, codeLength: 9 });
		const checkedIssues = validateEdtObject(adoptedDto, { baseObjectDto: baseCatalog, baseProjectExists: true });
		assert.ok(checkedIssues.some((i) => i.code === 'checked-state-mismatch'));

		const missingSourceIssues = validateEdtObject(adoptedDto, { baseObjectDto: null, baseProjectExists: false });
		assert.ok(missingSourceIssues.some((i) => i.code === 'adopted-source-missing'));

		const badNameDto = makeDto('commonModule', 'Если', 'commonModule', {
			server: true,
			global: true,
			clientManagedApplication: true,
			privileged: true,
		});
		badNameDto.attributes = [{ name: 'Повтор' }, { name: 'Повтор' }] as unknown as MdObjectPropertiesDto['attributes'];
		const cmIssues = validateEdtObject(badNameDto, { isExtension: true });
		assert.ok(cmIssues.some((i) => i.code === 'identifier-keyword'));
		assert.ok(cmIssues.some((i) => i.code === 'duplicate-child-name'));
		assert.ok(cmIssues.some((i) => i.code === 'common-module-global-server-client'));
		assert.ok(cmIssues.some((i) => i.code === 'cfe-common-module-global-server'));
		assert.ok(cmIssues.some((i) => i.code === 'cfe-common-module-privileged'));
	});
});
