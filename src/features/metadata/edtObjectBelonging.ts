/**
 * Clean-room определение принадлежности и статусных значков объектов метаданных 1C:EDT.
 * Без зависимостей от VS Code API и без синхронного файлового I/O (`0 sync_fs`).
 *
 * @module edtObjectBelonging
 */

/** Подсказка для заимствованного объекта расширения. */
export const ADOPTED_HINT = 'Заимствован из расширяемой конфигурации';

/** Подсказки для режимов поддержки поставщика. */
export const SUPPORT_HINTS: Readonly<Record<'editable' | 'locked', string>> = {
	editable: 'На поддержке поставщика, изменение разрешено',
	locked: 'На поддержке поставщика, изменение запрещено',
};

/** Тема пиктограммы для выбора оттенка значка запрета редактирования. */
export type IconTheme = 'light' | 'dark';

/** Виды накладываемых значков. */
export type BadgeKind = 'adopted' | 'locked' | 'support' | 'editingOff';

interface ViewBoxRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

interface SvgBadgeFragment {
	readonly paint: string;
	readonly cut?: string;
	readonly hole?: string;
}

const ADOPTED_PALETTE = '#E1B74D';
const LOCKED_PALETTE = '#E8952D';
const SUPPORT_PALETTE = '#D8C68A';
const EDITING_OFF_LIGHT = '#C0392B';
const EDITING_OFF_DARK = '#E05B4D';

const TYPE_PREFIX_TO_MD_TYPE: Readonly<Record<string, string>> = {
	Catalog: 'Catalog',
	CatalogRef: 'Catalog',
	CatalogObject: 'Catalog',
	Document: 'Document',
	DocumentRef: 'Document',
	DocumentObject: 'Document',
	Enum: 'Enum',
	EnumRef: 'Enum',
	ChartOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
	ChartOfCharacteristicTypesRef: 'ChartOfCharacteristicTypes',
	ChartOfCharacteristicTypesObject: 'ChartOfCharacteristicTypes',
	ChartOfAccounts: 'ChartOfAccounts',
	ChartOfAccountsRef: 'ChartOfAccounts',
	ChartOfAccountsObject: 'ChartOfAccounts',
	ChartOfCalculationTypes: 'ChartOfCalculationTypes',
	ChartOfCalculationTypesRef: 'ChartOfCalculationTypes',
	ChartOfCalculationTypesObject: 'ChartOfCalculationTypes',
	BusinessProcess: 'BusinessProcess',
	BusinessProcessRef: 'BusinessProcess',
	BusinessProcessObject: 'BusinessProcess',
	Task: 'Task',
	TaskRef: 'Task',
	TaskObject: 'Task',
	ExchangePlan: 'ExchangePlan',
	ExchangePlanRef: 'ExchangePlan',
	ExchangePlanObject: 'ExchangePlan',
	DefinedType: 'DefinedType',
	CommonAttribute: 'CommonAttribute',
	CommonModule: 'CommonModule',
	CommonCommand: 'CommonCommand',
	CommonForm: 'CommonForm',
	InformationRegister: 'InformationRegister',
	InformationRegisterRecordSet: 'InformationRegister',
	AccumulationRegister: 'AccumulationRegister',
	AccumulationRegisterRecordSet: 'AccumulationRegister',
	AccountingRegister: 'AccountingRegister',
	AccountingRegisterRecordSet: 'AccountingRegister',
	CalculationRegister: 'CalculationRegister',
	CalculationRegisterRecordSet: 'CalculationRegister',
};

const MDO_REF_PATTERN =
	/<(?:\w+:)?(?:types|source|content|mdObject)\b[^>]*>\s*([A-Za-z]+)\.([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*<\/(?:\w+:)?(?:types|source|content|mdObject)>/g;

/** Возвращает `true`, если `objectBelonging` соответствует заимствованному объекту (`Adopted`). */
export function isAdopted(objectBelonging: unknown): boolean {
	return typeof objectBelonging === 'string' && objectBelonging.trim().toLowerCase() === 'adopted';
}

function fmtCoord(value: number): string {
	return String(Math.round(value * 100) / 100);
}

function parseSvgViewBox(svg: string): ViewBoxRect | undefined {
	const match = /viewBox="\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*"/.exec(svg);
	if (!match) {
		return undefined;
	}
	const x = Number(match[1]);
	const y = Number(match[2]);
	const width = Number(match[3]);
	const height = Number(match[4]);
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
		return undefined;
	}
	return { x, y, width, height };
}

function renderLockGlyph(box: ViewBoxRect, cx: number, cy: number, color: string): string {
	const w = box.width;
	const bodyW = w * 0.3;
	const bodyH = w * 0.22;
	const bodyX = cx - bodyW / 2;
	const bodyY = cy - w * 0.02;
	const shackleR = w * 0.09;
	const strokeW = w * 0.05;
	return (
		`\t<path d="M ${fmtCoord(cx - shackleR)} ${fmtCoord(bodyY)} v ${fmtCoord(-w * 0.06)}` +
		` a ${fmtCoord(shackleR)} ${fmtCoord(shackleR)} 0 0 1 ${fmtCoord(shackleR * 2)} 0 v ${fmtCoord(w * 0.06)}"` +
		` fill="none" stroke="${color}" stroke-width="${fmtCoord(strokeW)}"/>\n` +
		`\t<rect x="${fmtCoord(bodyX)}" y="${fmtCoord(bodyY)}" width="${fmtCoord(bodyW)}" height="${fmtCoord(bodyH)}"` +
		` rx="${fmtCoord(w * 0.04)}" fill="${color}"/>\n`
	);
}

function renderBadgeFragment(box: ViewBoxRect, kind: BadgeKind, theme: IconTheme): SvgBadgeFragment {
	if (kind === 'support') {
		const side = box.width * 0.313;
		const rx = box.x + box.width * 0.208 - side / 2;
		const ry = box.y + box.height * 0.792 - side / 2;
		return {
			paint:
				`\t<rect x="${fmtCoord(rx)}" y="${fmtCoord(ry)}" width="${fmtCoord(side)}" height="${fmtCoord(side)}"` +
				` rx="${fmtCoord(box.width * 0.042)}" fill="${SUPPORT_PALETTE}"/>\n`,
		};
	}

	if (kind === 'editingOff') {
		const color = theme === 'dark' ? EDITING_OFF_DARK : EDITING_OFF_LIGHT;
		const cx = box.x + box.width * 0.792;
		const cy = box.y + box.height * 0.792;
		const radius = box.width * 0.208;
		const halfBar = (box.width * 0.229) / 2;
		const stroke = box.width * 0.063;
		return {
			paint: `\t<circle cx="${fmtCoord(cx)}" cy="${fmtCoord(cy)}" r="${fmtCoord(radius)}" fill="${color}"/>\n`,
			cut: `<circle cx="${fmtCoord(cx)}" cy="${fmtCoord(cy)}" r="${fmtCoord(radius + stroke / 2)}" fill="#000000"/>`,
			hole:
				`<path d="M ${fmtCoord(cx - halfBar)} ${fmtCoord(cy + halfBar)}` +
				` L ${fmtCoord(cx + halfBar)} ${fmtCoord(cy - halfBar)}"` +
				` stroke="#000000" stroke-width="${fmtCoord(stroke)}" stroke-linecap="round" fill="none"/>`,
		};
	}

	const cx = box.x + box.width * 0.771;
	const cy = box.y + box.height * 0.229;

	if (kind === 'locked') {
		return {
			paint: renderLockGlyph(box, cx, cy, LOCKED_PALETTE),
			cut:
				`<circle cx="${fmtCoord(cx)}" cy="${fmtCoord(cy + box.width * 0.06)}"` +
				` r="${fmtCoord(box.width * 0.26)}" fill="#000000"/>`,
		};
	}

	const radius = box.width * 0.24;
	const stroke = box.width * 0.063;
	const halfH = (box.width * 0.23) / 2;
	const halfW = (box.width * 0.19) / 2;
	return {
		paint: `\t<circle cx="${fmtCoord(cx)}" cy="${fmtCoord(cy)}" r="${fmtCoord(radius)}" fill="${ADOPTED_PALETTE}"/>\n`,
		cut:
			`<circle cx="${fmtCoord(cx)}" cy="${fmtCoord(cy)}"` +
			` r="${fmtCoord(radius + stroke / 2)}" fill="#000000"/>`,
		hole:
			`<path d="M ${fmtCoord(cx - halfW)} ${fmtCoord(cy + halfH)} L ${fmtCoord(cx)} ${fmtCoord(cy - halfH)}` +
			` L ${fmtCoord(cx + halfW)} ${fmtCoord(cy + halfH)} M ${fmtCoord(cx - halfW * 0.62)} ${fmtCoord(cy + halfH * 0.3)}` +
			` L ${fmtCoord(cx + halfW * 0.62)} ${fmtCoord(cy + halfH * 0.3)}"` +
			` fill="none" stroke="#000000" stroke-width="${fmtCoord(box.width * 0.055)}"` +
			` stroke-linecap="round" stroke-linejoin="round"/>`,
	};
}

/** Накладывает значок заимствования на SVG-разметку. */
export function composeAdoptedSvg(baseSvg: string): string {
	return composeBadgeSvg(baseSvg, ['adopted'], 'light');
}

/** Накладывает набор значков на SVG-разметку с учётом светлой или тёмной темы. */
export function composeBadgeSvg(baseSvg: string, kinds: readonly BadgeKind[], theme: IconTheme): string {
	const box = parseSvgViewBox(baseSvg);
	const svgOpen = baseSvg.indexOf('<svg');
	const bodyStart = svgOpen < 0 ? -1 : baseSvg.indexOf('>', svgOpen) + 1;
	const bodyEnd = baseSvg.lastIndexOf('</svg>');
	if (!box || bodyStart <= 0 || bodyEnd < bodyStart || kinds.length === 0) {
		return baseSvg;
	}

	const areaAttrs = `x="${fmtCoord(box.x)}" y="${fmtCoord(box.y)}" width="${fmtCoord(box.width)}" height="${fmtCoord(box.height)}"`;
	const buildMask = (id: string, shapes: string): string =>
		`\t\t<mask id="${id}" maskUnits="userSpaceOnUse" ${areaAttrs}><rect ${areaAttrs} fill="#FFFFFF"/>${shapes}</mask>\n`;

	const fragments = kinds.map((kind) => renderBadgeFragment(box, kind, theme));
	const cutShapes = fragments.map((f) => f.cut ?? '').join('');
	let defsBlock = cutShapes ? buildMask('badge-cut', cutShapes) : '';
	let paintBlock = '';

	fragments.forEach((fragment, idx) => {
		if (fragment.hole) {
			defsBlock += buildMask(`badge-hole-${idx}`, fragment.hole);
			paintBlock += `\t<g mask="url(#badge-hole-${idx})">\n${fragment.paint}\t</g>\n`;
		} else {
			paintBlock += fragment.paint;
		}
	});

	let innerBody = baseSvg.slice(bodyStart, bodyEnd);
	if (cutShapes) {
		innerBody = `\n\t<g mask="url(#badge-cut)">${innerBody}\t</g>\n`;
	}

	return (
		baseSvg.slice(0, bodyStart) +
		(defsBlock ? `\n\t<defs>\n${defsBlock}\t</defs>` : '') +
		innerBody +
		paintBlock +
		baseSvg.slice(bodyEnd)
	);
}

/** Извлекает из XML `.mdo` все ссылки на объекты метаданных в формате `<MdType>.<Имя>`. */
export function extractAdoptedDependencies(mdoXml: string): string[] {
	const refs = new Set<string>();
	for (const match of mdoXml.matchAll(MDO_REF_PATTERN)) {
		const mdType = TYPE_PREFIX_TO_MD_TYPE[match[1]];
		if (mdType) {
			refs.add(`${mdType}.${match[2]}`);
		}
	}
	return [...refs].sort();
}

/** Возвращает ссылки `<MdType>.<Имя>` из `.mdo`, отсутствующие в `Configuration.mdo` расширения. */
export function findMissingAdoptedReferences(mdoXml: string, configurationMdoXml: string): string[] {
	return extractAdoptedDependencies(mdoXml).filter((ref) => !configurationMdoXml.includes(`>${ref}<`));
}
