/**
 * Чистые типы и нормализаторы дизайн-системы `1C-AGY Studio UI` (без зависимостей от `vscode`).
 * @module agyUiThemeCore
 */

export type AgyVisualStyle = 'agy-studio' | 'classic';
export type AgyAccentTheme = 'teal-indigo' | 'amber-1c';
export type FormEditorLayoutPreset = 'studio' | 'edt-classic';
export type MetadataNavigatorMode = 'studio' | 'native';
export type AgyColorThemeKind = 'light' | 'dark' | 'highContrast' | 'highContrastLight';

export interface AgyUiThemeConfig {
	readonly visualStyle: AgyVisualStyle;
	readonly accentTheme: AgyAccentTheme;
	readonly formLayoutPreset: FormEditorLayoutPreset;
	readonly metadataNavigatorMode: MetadataNavigatorMode;
	readonly colorThemeKind?: AgyColorThemeKind;
}

export type AgyEngineKind = 'native-edt' | 'legacy-xml';

export interface AgyEngineBadgeInput {
	readonly engine: AgyEngineKind;
	readonly parseMs?: number;
	readonly label?: string;
	readonly details?: readonly string[];
}

export interface AgyEngineBadgeMeta {
	readonly engine: AgyEngineKind;
	readonly isNative: boolean;
	readonly badgeText: string;
	readonly parseMs?: number;
	readonly jreText: string;
	readonly details: readonly string[];
}

export const DEFAULT_AGY_UI_THEME: AgyUiThemeConfig = {
	visualStyle: 'agy-studio',
	accentTheme: 'teal-indigo',
	formLayoutPreset: 'studio',
	metadataNavigatorMode: 'studio',
};

export function normalizeAgyVisualStyle(raw: unknown): AgyVisualStyle {
	return raw === 'classic' ? 'classic' : 'agy-studio';
}

export function normalizeAgyAccentTheme(raw: unknown): AgyAccentTheme {
	return raw === 'amber-1c' ? 'amber-1c' : 'teal-indigo';
}

export function normalizeFormLayoutPreset(raw: unknown): FormEditorLayoutPreset {
	return raw === 'edt-classic' ? 'edt-classic' : 'studio';
}

export function normalizeMetadataNavigatorMode(raw: unknown): MetadataNavigatorMode {
	return raw === 'native' ? 'native' : 'studio';
}

export function normalizeAgyColorThemeKind(raw: unknown): AgyColorThemeKind | undefined {
	if (raw === 'light' || raw === 'dark' || raw === 'highContrast' || raw === 'highContrastLight') {
		return raw;
	}
	return undefined;
}

export function normalizeAgyUiTheme(raw?: {
	visualStyle?: unknown;
	accentTheme?: unknown;
	formLayoutPreset?: unknown;
	metadataNavigatorMode?: unknown;
	colorThemeKind?: unknown;
}): AgyUiThemeConfig {
	const colorThemeKind = normalizeAgyColorThemeKind(raw?.colorThemeKind);
	const base: AgyUiThemeConfig = {
		visualStyle: normalizeAgyVisualStyle(raw?.visualStyle),
		accentTheme: normalizeAgyAccentTheme(raw?.accentTheme),
		formLayoutPreset: normalizeFormLayoutPreset(raw?.formLayoutPreset),
		metadataNavigatorMode: normalizeMetadataNavigatorMode(raw?.metadataNavigatorMode),
	};
	return colorThemeKind ? { ...base, colorThemeKind } : base;
}

export function agyUiThemeHtmlAttrs(theme: AgyUiThemeConfig): string {
	const attrs = [`data-agy-style="${theme.visualStyle}"`, `data-agy-accent="${theme.accentTheme}"`];
	if (theme.colorThemeKind) {
		attrs.push(`data-agy-color-kind="${theme.colorThemeKind}"`);
	}
	return attrs.join(' ');
}

export function applyAgyUiThemeToBody(
	body: { setAttribute(name: string, value: string): void; removeAttribute?(name: string): void },
	theme: AgyUiThemeConfig,
): void {
	body.setAttribute('data-agy-style', theme.visualStyle);
	body.setAttribute('data-agy-accent', theme.accentTheme);
	if (theme.colorThemeKind) {
		body.setAttribute('data-agy-color-kind', theme.colorThemeKind);
	} else {
		body.removeAttribute?.('data-agy-color-kind');
	}
}

export function formatParseDurationMs(parseMs?: number): string | undefined {
	if (typeof parseMs !== 'number' || !Number.isFinite(parseMs) || parseMs < 0) {
		return undefined;
	}
	if (parseMs < 1) {
		return '<1 мс';
	}
	if (parseMs < 10) {
		return `${parseMs.toFixed(1)} мс`;
	}
	return `${Math.round(parseMs)} мс`;
}

export function buildAgyEngineBadgeMeta(input: AgyEngineBadgeInput): AgyEngineBadgeMeta {
	const isNative = input.engine === 'native-edt';
	const msLabel = formatParseDurationMs(input.parseMs);
	const baseLabel = input.label?.trim() || (isNative ? 'Native EDT' : 'Legacy XML');
	const badgeText = isNative
		? ['⚡', baseLabel, msLabel, 'Без JRE'].filter(Boolean).join(' · ')
		: [baseLabel, msLabel, 'Стандартный парсер'].filter(Boolean).join(' · ');

	return {
		engine: input.engine,
		isNative,
		badgeText,
		parseMs: input.parseMs,
		jreText: 'Не требуется (100% нативный TypeScript)',
		details: input.details ?? [],
	};
}
