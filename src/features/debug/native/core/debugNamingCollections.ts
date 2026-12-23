/**
 * Clean-Room classifier for 1C:Enterprise naming collections — platform types
 * that advertise both `isSupportIContext` and `isIIndexedCollectionRO`/`isSupportIEnumValue`
 * but are best displayed as named properties rather than `[0], [1], ...` partitions.
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module debugNamingCollections
 */

const EXACT_NAMING_TYPES_LOWER = new Set([
	'accountingregistersmanager',
	'accumulationregistersmanager',
	'appearancesetting',
	'basecalculationtypesrow',
	'businessprocessroutepointcases',
	'businessprocessroutepoints',
	'businessprocessesmanager',
	'calculationregistersmanager',
	'catalogsmanager',
	'chartsofaccountsmanager',
	'chartsofcalculationtypesmanager',
	'chartsofcharacteristictypesmanager',
	'commandbarbuttons',
	'conditionalappearance',
	'constantsmanager',
	'dataanalysiscolumns',
	'dataanalysisparameters',
	'datacompositionappearancetemplatelib',
	'datacompositionschemadatasources',
	'dataprocessorsmanager',
	'datasourcedescriptioncolumns',
	'displacingcalculationtypesrow',
	'documentjournalsmanager',
	'documentsmanager',
	'enumsmanager',
	'exchangeplansmanager',
	'extdimensiontypesrow',
	'filtercriteriamanager',
	'fixedstructure',
	'formattributes',
	'formcommands',
	'formdataitems',
	'formitems',
	'informationregistersmanager',
	'leadingcalculationtypesrow',
	'metadataobjectcollection',
	'reportsmanager',
	'sequencesmanager',
	'settingsstoragesmanager',
	'structure',
	'tasksmanager',
	'условноеоформление',
	'фиксированнаяструктура',
	'структура',
	'реквизитыформы',
	'командыформы',
	'элементыформы',
	'кнопкикоманднойпанели',
]);

const NAMING_SUFFIX_RE = /(?:manager|tabularsectionrow|extdimensiontypesrow|менеджер|строкатабличнойчасти)$/i;
const NAMING_PREFIX_RE = /^(?:datacomposition|настройкикомпоновкиданных|схемакомпоновкиданных|справочникменеджер|документменеджер|регистр)/i;

/**
 * Returns `true` if the given 1C type name should expand via `context` properties
 * instead of indexed/enum numeric partitions.
 */
export function isNamingCollectionType(typeName: string | undefined): boolean {
	if (!typeName) {
		return false;
	}
	const trimmed = typeName.trim();
	if (!trimmed) {
		return false;
	}
	const lower = trimmed.toLowerCase();
	if (EXACT_NAMING_TYPES_LOWER.has(lower)) {
		return true;
	}
	return NAMING_SUFFIX_RE.test(trimmed) || NAMING_PREFIX_RE.test(trimmed);
}
