/**
 * Принадлежность объекта расширения: собственный он или заимствованный.
 *
 * Заимствованный объект живёт по правилам расширяемой конфигурации, поэтому в дереве он помечается
 * значком поверх пиктограммы, а редактирование состава ему недоступно. Признак нормализуется
 * из разных вариантов написания (включая `Adopted` и `Заимствованный`), поэтому сравнение здесь одно на всех.
 *
 * @module objectBelonging
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../shared/logger';

/** Пара пиктограмм для светлой и тёмной темы. */
export type ThemedIcon = { readonly light: vscode.Uri; readonly dark: vscode.Uri };

/** Подсказка к заимствованному объекту в дереве. */
export const ADOPTED_HINT = 'Заимствован из расширяемой конфигурации';

/** Объект заимствован из расширяемой конфигурации. */
export function isAdopted(objectBelonging: unknown): boolean {
	return typeof objectBelonging === 'string' && objectBelonging.toLowerCase() === 'adopted';
}

/**
 * Углы для значков: доли, а не координаты. Пиктограммы нарисованы в двух системах координат,
 * и значок должен встать в угол любой из них.
 */
const BADGE_GEOMETRY = {
	centerX: 0.771,
	centerY: 0.229,
	radius: 0.24,
	stroke: 0.063,
	letterHeight: 0.23,
	letterWidth: 0.19,
} as const;

/** Левый нижний угол: там стоит признак поддержки, чтобы не спорить с замком. */
const SUPPORT_GEOMETRY = {
	centerX: 0.208,
	centerY: 0.792,
	side: 0.313,
	radius: 0.042,
} as const;

/** Правый нижний угол: запрет изменения конфигурации целиком. */
const EDITING_OFF_GEOMETRY = {
	centerX: 0.792,
	centerY: 0.792,
	radius: 0.208,
	bar: 0.229,
	stroke: 0.063,
} as const;

/**
 * Виды значков.
 *
 * Признаки независимы и складываются: объект на поддержке несёт бледный квадрат слева снизу,
 * а запрет изменения - янтарный замок справа сверху. Мелкие значки различают по месту и цвету,
 * а не по форме дужки.
 */
const BADGE_KINDS = {
	adopted: { color: '#E1B74D' },
	locked: { color: '#E8952D' },
	support: { color: '#D8C68A' },
	// Запрет читается сразу, поэтому цвет свой на каждую тему
	editingOff: { color: '#C0392B', darkColor: '#E05B4D' },
} as const;

type BadgeKind = keyof typeof BADGE_KINDS;

/** Тема пиктограммы: от неё зависит оттенок значка запрета. */
export type IconTheme = 'light' | 'dark';

/** Подсказки к режимам поддержки в дереве. */
export const SUPPORT_HINTS: Readonly<Record<'editable' | 'locked', string>> = {
	editable: 'На поддержке поставщика, изменение разрешено',
	locked: 'На поддержке поставщика, изменение запрещено',
};

/** Размеры холста пиктограммы из `viewBox`. */
function viewBox(svg: string): { x: number; y: number; width: number; height: number } | undefined {
	const parts = /viewBox="\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*"/.exec(svg);
	if (!parts) {
		return undefined;
	}
	const [x, y, width, height] = parts.slice(1, 5).map(Number);
	return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/** Число для координаты SVG: без хвоста незначащих нулей. */
function round(value: number): string {
	return String(Math.round(value * 100) / 100);
}

type Box = { x: number; y: number; width: number; height: number };

/**
 * Значок на пиктограмме.
 *
 * `cut` - фигура, которую вырезают из пиктограммы под значком: так значок отделён от рисунка
 * прозрачным кольцом и не зависит от цвета панели и выделения. `hole` - то, что вырезают из
 * самого значка (буква, косая черта).
 */
type Badge = { paint: string; cut?: string; hole?: string };

/**
 * Накладывает значок заимствования на пиктограмму.
 *
 * @param baseSvg Разметка исходной пиктограммы
 * @returns Разметка со значком либо исходная, если холст пиктограммы разобрать не удалось
 */
export function composeAdoptedSvg(baseSvg: string): string {
	return composeBadgeSvg(baseSvg, ['adopted'], 'light');
}

/**
 * Накладывает значки на пиктограмму.
 *
 * @param kinds Виды значков; каждый стоит в своём углу, поэтому складываются без наложения
 * @param theme Тема пиктограммы: от неё зависит оттенок значка запрета
 */
export function composeBadgeSvg(baseSvg: string, kinds: readonly BadgeKind[], theme: IconTheme): string {
	const box = viewBox(baseSvg);
	const openTag = baseSvg.indexOf('<svg');
	const bodyStart = openTag < 0 ? -1 : baseSvg.indexOf('>', openTag) + 1;
	const close = baseSvg.lastIndexOf('</svg>');
	if (!box || bodyStart <= 0 || close < bodyStart || kinds.length === 0) {
		return baseSvg;
	}
	const badges = kinds.map((kind) => badgeSvg(box, kind, theme));
	const area = `x="${round(box.x)}" y="${round(box.y)}" width="${round(box.width)}" height="${round(box.height)}"`;
	const mask = (id: string, shapes: string): string =>
		`\t\t<mask id="${id}" maskUnits="userSpaceOnUse" ${area}>` +
		`<rect ${area} fill="#FFFFFF"/>${shapes}</mask>\n`;
	const cuts = badges.map((badge) => badge.cut ?? '').join('');
	let defs = cuts ? mask('badge-cut', cuts) : '';
	let paints = '';
	badges.forEach((badge, index) => {
		if (badge.hole) {
			defs += mask(`badge-hole-${index}`, badge.hole);
			paints += `\t<g mask="url(#badge-hole-${index})">\n${badge.paint}\t</g>\n`;
		} else {
			paints += badge.paint;
		}
	});
	let body = baseSvg.slice(bodyStart, close);
	if (cuts) {
		body = `\n\t<g mask="url(#badge-cut)">${body}\t</g>\n`;
	}
	return (
		baseSvg.slice(0, bodyStart) +
		(defs ? `\n\t<defs>\n${defs}\t</defs>` : '') +
		body +
		paints +
		baseSvg.slice(close)
	);
}

function badgeSvg(box: Box, kind: BadgeKind, theme: IconTheme): Badge {
	const paint = BADGE_KINDS[kind];
	const color = theme === 'dark' && 'darkColor' in paint ? paint.darkColor : paint.color;
	if (kind === 'support') {
		const side = box.width * SUPPORT_GEOMETRY.side;
		const x = box.x + box.width * SUPPORT_GEOMETRY.centerX - side / 2;
		const y = box.y + box.height * SUPPORT_GEOMETRY.centerY - side / 2;
		return {
			paint:
				`\t<rect x="${round(x)}" y="${round(y)}" width="${round(side)}" height="${round(side)}"` +
				` rx="${round(box.width * SUPPORT_GEOMETRY.radius)}" fill="${paint.color}"/>\n`,
		};
	}
	if (kind === 'editingOff') {
		const centerX = box.x + box.width * EDITING_OFF_GEOMETRY.centerX;
		const centerY = box.y + box.height * EDITING_OFF_GEOMETRY.centerY;
		const radius = box.width * EDITING_OFF_GEOMETRY.radius;
		const bar = (box.width * EDITING_OFF_GEOMETRY.bar) / 2;
		const stroke = box.width * EDITING_OFF_GEOMETRY.stroke;
		return {
			paint: `\t<circle cx="${round(centerX)}" cy="${round(centerY)}" r="${round(radius)}" fill="${color}"/>\n`,
			cut: `<circle cx="${round(centerX)}" cy="${round(centerY)}" r="${round(radius + stroke / 2)}" fill="#000000"/>`,
			hole:
				`<path d="M ${round(centerX - bar)} ${round(centerY + bar)}` +
				` L ${round(centerX + bar)} ${round(centerY - bar)}"` +
				` stroke="#000000" stroke-width="${round(stroke)}" stroke-linecap="round" fill="none"/>`,
		};
	}
	const cx = box.x + box.width * BADGE_GEOMETRY.centerX;
	const cy = box.y + box.height * BADGE_GEOMETRY.centerY;
	if (kind === 'locked') {
		return {
			paint: lockBadgeSvg(box, cx, cy, paint.color),
			cut:
				`<circle cx="${round(cx)}" cy="${round(cy + box.width * 0.06)}"` +
				` r="${round(box.width * 0.26)}" fill="#000000"/>`,
		};
	}
	// Заимствование: залитый кружок с вырезанной буквой. Тонкий контур с текстом в размере
	// дерева не читался
	const radius = box.width * BADGE_GEOMETRY.radius;
	const half = (box.width * BADGE_GEOMETRY.letterHeight) / 2;
	const side = (box.width * BADGE_GEOMETRY.letterWidth) / 2;
	return {
		paint: `\t<circle cx="${round(cx)}" cy="${round(cy)}" r="${round(radius)}" fill="${paint.color}"/>\n`,
		cut:
			`<circle cx="${round(cx)}" cy="${round(cy)}"` +
			` r="${round(radius + (box.width * BADGE_GEOMETRY.stroke) / 2)}" fill="#000000"/>`,
		hole:
			`<path d="M ${round(cx - side)} ${round(cy + half)} L ${round(cx)} ${round(cy - half)}` +
			` L ${round(cx + side)} ${round(cy + half)} M ${round(cx - side * 0.62)} ${round(cy + half * 0.3)}` +
			` L ${round(cx + side * 0.62)} ${round(cy + half * 0.3)}"` +
			` fill="none" stroke="#000000" stroke-width="${round(box.width * 0.055)}"` +
			` stroke-linecap="round" stroke-linejoin="round"/>`,
	};
}

/** Маленький замок: дужка и корпус в правом верхнем углу пиктограммы. */
function lockBadgeSvg(
	box: Box,
	cx: number,
	cy: number,
	color: string
): string {
	const w = box.width;
	const bodyW = w * 0.3;
	const bodyH = w * 0.22;
	const bodyX = cx - bodyW / 2;
	const bodyY = cy - w * 0.02;
	const shackleR = w * 0.09;
	const stroke = w * 0.05;
	return (
		`\t<path d="M ${round(cx - shackleR)} ${round(bodyY)} v ${round(-w * 0.06)}` +
		` a ${round(shackleR)} ${round(shackleR)} 0 0 1 ${round(shackleR * 2)} 0 v ${round(w * 0.06)}"` +
		` fill="none" stroke="${color}" stroke-width="${round(stroke)}"/>\n` +
		`\t<rect x="${round(bodyX)}" y="${round(bodyY)}" width="${round(bodyW)}" height="${round(bodyH)}"` +
		` rx="${round(w * 0.04)}" fill="${color}"/>\n`
	);
}

/** Каталог для составленных пиктограмм; до вызова из дерева значок не накладывается. */
let iconCacheDir: string | undefined;

/** Составленные за сеанс пиктограммы: путь исходной -> путь готовой либо пусто, если не вышло. */
const composedIcons = new Map<string, string | undefined>();

/**
 * Включает пометку заимствованных объектов в дереве.
 *
 * Дерево показывает пиктограмму только файлом, поэтому составленная разметка кладётся в каталог
 * расширения. Файлы пишутся заново на каждый сеанс: так они не отстают от пиктограмм после
 * обновления расширения.
 *
 * @param cacheDir Каталог для составленных пиктограмм
 */
export function initAdoptedIcons(cacheDir: string): void {
	iconCacheDir = cacheDir;
	composedIcons.clear();
}

/** Путь готовой пиктограммы со значками; пусто, если составить её не удалось. */
function composedIconPath(
	cacheDir: string,
	variant: IconTheme,
	baseFsPath: string,
	kinds: readonly BadgeKind[]
): string | undefined {
	const suffix = kinds.join('-');
	// Тема в ключе: значок запрета у светлой и тёмной разный, даже когда
	// пиктограмма у них одна
	const cacheKey = `${suffix} ${variant} ${baseFsPath}`;
	if (composedIcons.has(cacheKey)) {
		return composedIcons.get(cacheKey);
	}
	let composed: string | undefined;
	try {
		const target = path.join(cacheDir, suffix, variant, path.basename(baseFsPath));
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, composeBadgeSvg(fs.readFileSync(baseFsPath, 'utf8'), kinds, variant), 'utf8');
		composed = target;
	} catch (error) {
		logger.warn(`Не удалось пометить пиктограмму значком: ${String(error)}`);
	}
	composedIcons.set(cacheKey, composed);
	return composed;
}

/**
 * Пиктограмма со значком заимствования.
 *
 * @param base Пиктограмма объекта
 * @returns Пиктограмма со значком либо исходная, если составить её не удалось
 */
export function adoptedIcon(base: ThemedIcon): ThemedIcon {
	return badgedIcon(base, ['adopted']);
}

/**
 * Пиктограмма с признаками поддержки: бледный квадрат слева снизу говорит, что объект на
 * поддержке, серый замок справа сверху - что изменение запрещено.
 *
 * @param support Действующее правило узла: {@code locked} либо {@code editable}
 */
export function supportIcon(base: ThemedIcon, support: string, editingOff = false): ThemedIcon {
	const kinds: BadgeKind[] = [];
	if (support === 'locked' || support === 'editable' || editingOff) {
		kinds.push('support');
	}
	if (support === 'locked') {
		kinds.push('locked');
	}
	if (editingOff) {
		kinds.push('editingOff');
	}
	return kinds.length > 0 ? badgedIcon(base, kinds) : base;
}

function badgedIcon(base: ThemedIcon, kinds: readonly BadgeKind[]): ThemedIcon {
	const cacheDir = iconCacheDir;
	if (cacheDir === undefined) {
		return base;
	}
	const light = composedIconPath(cacheDir, 'light', base.light.fsPath, kinds);
	const dark = composedIconPath(cacheDir, 'dark', base.dark.fsPath, kinds);
	if (light === undefined || dark === undefined) {
		return base;
	}
	return { light: vscode.Uri.file(light), dark: vscode.Uri.file(dark) };
}

/**
 * Соответствие префиксов типов EDT каноническому виду объекта метаданных в `Configuration.mdo`.
 * Например, `CatalogRef.Контрагенты` -> `Catalog.Контрагенты`.
 */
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

const MDO_REF_PATTERN = /<(?:\w+:)?(?:types|source|content|mdObject)\b[^>]*>\s*([A-Za-z]+)\.([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*<\/(?:\w+:)?(?:types|source|content|mdObject)>/g;

/**
 * Извлекает из XML `.mdo` все ссылки на объекты метаданных в каноническом формате `<MdType>.<Имя>`.
 */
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

/**
 * Возвращает список объектов (`<MdType>.<Имя>`), которые используются в `.mdo`,
 * но отсутствуют в `Configuration.mdo` расширения (требуют заимствования `objectBelonging = Adopted`).
 */
export function findMissingAdoptedReferences(mdoXml: string, configurationMdoXml: string): string[] {
	return extractAdoptedDependencies(mdoXml).filter(
		(ref) => !configurationMdoXml.includes(`>${ref}<`)
	);
}
