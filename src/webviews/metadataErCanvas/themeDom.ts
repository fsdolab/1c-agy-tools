/**
 * Тема VS Code в webview ER-диаграммы: чтение CSS-переменных и слежение за сменой темы.
 *
 * @module webviews/metadataErCanvas/themeDom
 */

import { opaque, parseColor, themeKind, WHITE } from './theme';
import type { ErTheme, Rgb } from './theme';

/** Цвета темы по умолчанию: на случай, если переменная не задана. */
const DARK_FALLBACK = {
	background: '#1f1f1f',
	foreground: '#cccccc',
	muted: '#9d9d9d',
	seed: '#cca700',
	selected: '#d18616',
	fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
} as const;

const LIGHT_FALLBACK = {
	background: '#ffffff',
	foreground: '#3b3b3b',
	muted: '#616161',
	seed: '#b8860b',
	selected: '#c56e00',
	fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
} as const;

function defaultFallback(): typeof DARK_FALLBACK | typeof LIGHT_FALLBACK {
	const isLight =
		document.body.classList.contains('vscode-light') ||
		document.body.classList.contains('vscode-high-contrast-light');
	return isLight ? LIGHT_FALLBACK : DARK_FALLBACK;
}

/**
 * Приводит значение CSS-переменной к цвету: запись, которую не разбирает
 * {@link parseColor}, вычисляет браузер.
 */
function resolveColor(value: string, probe: HTMLElement): Rgb | undefined {
	const parsed = parseColor(value);
	if (parsed || value === '') {
		return parsed;
	}
	probe.style.color = '';
	probe.style.color = value;
	return probe.style.color === '' ? undefined : parseColor(getComputedStyle(probe).color);
}

/**
 * Читает цвета текущей темы из CSS-переменных VS Code.
 *
 * @returns Тема для оформления схемы
 */
export function readErTheme(): ErTheme {
	const styles = getComputedStyle(document.body);
	const variable = (name: string): string => styles.getPropertyValue(name).trim();
	const fallback = defaultFallback();
	const probe = document.createElement('span');
	probe.hidden = true;
	document.body.appendChild(probe);
	try {
		const color = (name: string, fb: string): Rgb =>
			resolveColor(variable(name), probe) ?? (parseColor(fb) as Rgb);
		const background = opaque(color('--vscode-editor-background', fallback.background), WHITE);
		const read = (name: string, fb: string): Rgb => opaque(color(name, fb), background);
		return {
			kind: themeKind(document.body.dataset.vscodeThemeKind, background),
			background,
			foreground: read('--vscode-editor-foreground', fallback.foreground),
			muted: read('--vscode-descriptionForeground', fallback.muted),
			seed: read('--vscode-charts-yellow', fallback.seed),
			selected: read('--vscode-charts-orange', fallback.selected),
			fontFamily: variable('--vscode-font-family') || fallback.fontFamily,
		};
	} finally {
		probe.remove();
	}
}

/**
 * Вызывает `onChange`, когда VS Code меняет тему: переменные цветов лежат
 * в `style` корневого элемента, вид темы в атрибутах `body`.
 *
 * @param onChange - Перестроение оформления
 * @returns Отписка
 */
export function watchThemeChanges(onChange: () => void): () => void {
	let pending = 0;
	const schedule = (): void => {
		if (pending === 0) {
			pending = requestAnimationFrame(() => {
				pending = 0;
				onChange();
			});
		}
	};
	const observer = new MutationObserver(schedule);
	observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
	observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-kind', 'data-vscode-theme-name'] });
	const onMessage = (event: MessageEvent): void => {
		const msg = event.data as {
			type?: string;
			uiTheme?: { visualStyle?: string; accentTheme?: string; colorThemeKind?: string };
		} | undefined;
		if (msg?.type === 'agyThemeChanged' && msg.uiTheme) {
			document.body.dataset.agyStyle = msg.uiTheme.visualStyle === 'classic' ? 'classic' : 'agy-studio';
			document.body.dataset.agyAccent = msg.uiTheme.accentTheme === 'amber-1c' ? 'amber-1c' : 'teal-indigo';
			if (msg.uiTheme.colorThemeKind) {
				document.body.dataset.agyColorKind = msg.uiTheme.colorThemeKind;
			} else {
				delete document.body.dataset.agyColorKind;
			}
			schedule();
		}
	};
	window.addEventListener('message', onMessage);
	return () => {
		observer.disconnect();
		window.removeEventListener('message', onMessage);
		if (pending !== 0) {
			cancelAnimationFrame(pending);
		}
	};
}
