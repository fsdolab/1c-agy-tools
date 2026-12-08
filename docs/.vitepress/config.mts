import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitepress';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const sharedAssets: Record<string, string> = {
	'favicon.png': path.join(repoRoot, 'resources', '1c-agy-icon.png'),
};

const contentTypes: Record<string, string> = {
	'.png': 'image/png',
	'.svg': 'image/svg+xml',
	'.gif': 'image/gif',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.mp4': 'video/mp4',
};

function sendFile(res: { setHeader(name: string, value: string): void; pipe?: unknown }, file: string) {
	res.setHeader('Content-Type', contentTypes[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
	fs.createReadStream(file).pipe(res as NodeJS.WritableStream);
}

function sharedAssetsPlugin() {
	return {
		name: 'shared-assets-from-resources',
		configureServer(server: { middlewares: { use(fn: (req: any, res: any, next: () => void) => void): void } }) {
			server.middlewares.use((req, res, next) => {
				const pathname = decodeURIComponent((req.url ?? '').split('?')[0]);
				const name = Object.keys(sharedAssets).find(
					(asset) => pathname === `/${asset}` || pathname.endsWith(`/${asset}`)
				);
				if (name) {
					return sendFile(res, sharedAssets[name]);
				}
				const match = pathname.match(/^\/(resources|walkthrough)\/(.+)$/);
				if (match) {
					const file = path.join(repoRoot, match[1], match[2]);
					const insideRepo = path.resolve(file).startsWith(path.join(repoRoot, match[1]) + path.sep);
					if (insideRepo && fs.existsSync(file) && fs.statSync(file).isFile()) {
						return sendFile(res, file);
					}
				}
				next();
			});
		},
	};
}

const guides = [
	{ text: 'Модульная архитектура', link: '/modules-architecture' },
	{ text: '1С: Проекты', link: '/projects' },
	{ text: '1С: Метаданные, расширения и СКД', link: '/metadata' },
	{ text: 'Редактор форм и Палитра свойств', link: '/form-editor' },
	{ text: 'Конструктор запросов 1С', link: '/query-builder' },
	{ text: 'ER-диаграммы', link: '/er-diagrams' },
	{ text: '1С: Отладка (без OneScript)', link: '/debug' },
	{ text: 'Тестирование и 1С:СППР', link: '/testing' },
	{ text: 'AI-фабрика AGY и MCP', link: '/ai-mcp' },
	{ text: 'Хранилище 1С и Git (1C-REP)', link: '/repo-sync' },
	{ text: '1С: Администрирование', link: '/admin' },
	{ text: '1С: Инструменты', link: '/tools' },
	{ text: '1С: Служебные файлы', link: '/service-files' },
	{ text: 'Профили запуска', link: '/launch-profiles' },
	{ text: 'Настройки окружения', link: '/environment' },
	{ text: '1С: Артефакты', link: '/artifacts' },
	{ text: '1С: Пакеты (Legacy OneScript)', link: '/packages' },
	{ text: '1С: Список дел', link: '/todo' },
	{ text: 'Автономный сервер', link: '/autonomous-server' },
	{ text: 'Данные через OData', link: '/odata' },
	{ text: 'Автоматизация', link: '/automation' },
	{ text: 'Docker и ibcmd', link: '/docker' },
	{ text: 'Внешние компоненты', link: '/components' },
	{ text: 'Безопасность и .env', link: '/security-and-env' },
	{ text: 'Сочетания клавиш', link: '/keyboard' },
];

const slugify = (text: string): string =>
	text
		.normalize('NFC')
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
		.replace(/ /g, '-')
		.replace(/^(\d)/, '_$1');

export default defineConfig({
	lang: 'ru-RU',
	title: '1C-AGY Tools',
	description:
		'Open-source расширение Visual Studio Code и Antigravity IDE для разработки на 1С:Предприятии (1C:EDT): редактор форм и метаданных, отладка, тестирование Vanessa/СППР и AI-фабрика AGY.',
	base: '/1c-agy-tools/',
	srcExclude: ['README.md'],
	cleanUrls: true,
	lastUpdated: true,
	head: [['link', { rel: 'icon', type: 'image/png', href: '/1c-agy-tools/favicon.png' }]],
	markdown: { anchor: { slugify } },
	vite: { plugins: [sharedAssetsPlugin()] },
	async buildEnd(siteConfig) {
		for (const [name, source] of Object.entries(sharedAssets)) {
			await fs.promises.copyFile(source, path.join(siteConfig.outDir, name));
		}
	},
	themeConfig: {
		logo: '/favicon.png',
		siteTitle: '1C-AGY Tools',
		nav: [
			{ text: 'Начало работы', link: '/getting-started', activeMatch: '^/getting-started' },
			{ text: 'Руководства', link: '/modules-architecture', activeMatch: '^/(?!$|getting-started|pro-modules)' },
			{ text: 'Pro-модули', link: '/pro-modules', activeMatch: '^/pro-modules' },
			{
				text: 'Установить',
				items: [
					{
						text: 'Файл .vsix из GitHub Releases',
						link: 'https://github.com/fsdolab/1c-agy-tools/releases',
					},
					{
						text: 'Исходный код на GitHub',
						link: 'https://github.com/fsdolab/1c-agy-tools',
					},
				],
			},
		],
		sidebar: [
			{
				text: 'Начало работы',
				items: [
					{ text: 'С чего начать', link: '/getting-started' },
					{ text: 'Модульная архитектура', link: '/modules-architecture' },
					{ text: 'Pro-модули и поддержка', link: '/pro-modules' },
				],
			},
			{ text: 'Руководства по функциям', items: guides },
		],
		socialLinks: [
			{ icon: 'github', link: 'https://github.com/fsdolab/1c-agy-tools' },
		],
		search: {
			provider: 'local',
			options: {
				translations: {
					button: { buttonText: 'Поиск', buttonAriaLabel: 'Поиск по документации' },
					modal: {
						displayDetails: 'Показать подробности',
						resetButtonTitle: 'Сбросить запрос',
						backButtonTitle: 'Закрыть поиск',
						noResultsText: 'Ничего не найдено по запросу',
						footer: {
							selectText: 'выбрать',
							navigateText: 'перейти',
							closeText: 'закрыть',
						},
					},
				},
			},
		},
		outline: { label: 'На этой странице' },
		docFooter: { prev: 'Назад', next: 'Вперёд' },
		lastUpdated: { text: 'Обновлено' },
		darkModeSwitchLabel: 'Тема',
		lightModeSwitchTitle: 'Переключить на светлую тему',
		darkModeSwitchTitle: 'Переключить на тёмную тему',
		sidebarMenuLabel: 'Меню',
		returnToTopLabel: 'Наверх',
		langMenuLabel: 'Язык',
		editLink: {
			pattern: 'https://github.com/fsdolab/1c-agy-tools/edit/main/docs/:path',
			text: 'Предложить правку на GitHub',
		},
		footer: {
			message: 'Распространяется по лицензии MIT.',
			copyright: '© 2026 FSDO LAB (1C-AGY Tools)',
		},
	},
});
