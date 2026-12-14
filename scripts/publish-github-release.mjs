#!/usr/bin/env node
/**
 * Автоматическая публикация GitHub Release + загрузка готового .vsix для 1C-AGY Tools.
 * Не требует установки gh CLI — использует сохранённую авторизацию Git Credential Manager
 * (`git credential fill` для github.com) или переменную окружения GITHUB_TOKEN / AGY_GITHUB_TOKEN.
 *
 * Использование:
 *   node scripts/publish-github-release.mjs --dry-run [--vsix ..\1c-agy-tools.vsix]
 *   node scripts/publish-github-release.mjs --publish [--vsix ..\1c-agy-tools.vsix] [--remote github]
 */

import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const repoRoot = process.cwd();
const args = process.argv.slice(2);

function getArgValue(flag, fallback) {
	const idx = args.indexOf(flag);
	if (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('-')) {
		return args[idx + 1];
	}
	return fallback;
}

const doPublish = args.includes('--publish');
const dryRun = args.includes('--dry-run') || !doPublish;
const isDraft = args.includes('--draft');
const isPrerelease = args.includes('--prerelease');
const remoteName = getArgValue('--remote', 'github');
const publicBranch = getArgValue('--local-branch', 'github-public');
const explicitVsix = getArgValue('--vsix', '');

function runGit(gitArgs, options = {}) {
	return execFileSync('git', ['-C', repoRoot, ...gitArgs], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		...options,
	}).trim();
}

function readPackageMeta() {
	const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
	return {
		name: pkg.name || '1c-agy-tools',
		version: pkg.version || '0.0.0',
	};
}

function extractChangelogSection(version) {
	const changelogPath = path.join(repoRoot, 'CHANGELOG.md');
	if (!fs.existsSync(changelogPath)) {
		return '';
	}
	const lines = fs.readFileSync(changelogPath, 'utf8').replace(/\r\n/g, '\n').split('\n');
	const startIdx = lines.findIndex((line) => line.startsWith(`## [${version}]`));
	if (startIdx < 0) {
		return '';
	}
	const out = [];
	for (let i = startIdx + 1; i < lines.length; i += 1) {
		if (lines[i].startsWith('## [')) {
			break;
		}
		out.push(lines[i]);
	}
	return out.join('\n').trim();
}

function parseOwnerRepo(remoteUrl) {
	const m = remoteUrl.match(/github\.com[:/]([^/]+)\/([^/.]+?)(?:\.git)?$/i);
	if (!m) {
		throw new Error(`Не удалось определить owner/repo из URL "${remoteUrl}"`);
	}
	return { owner: m[1], repo: m[2] };
}

function resolveGitHubToken() {
	const envToken = (process.env.GITHUB_TOKEN || process.env.AGY_GITHUB_TOKEN || '').trim();
	if (envToken) {
		return envToken;
	}
	const out = execFileSync('git', ['credential', 'fill'], {
		input: 'protocol=https\nhost=github.com\n\n',
		encoding: 'utf8',
		stdio: ['pipe', 'pipe', 'pipe'],
	});
	for (const line of out.split(/\r?\n/)) {
		if (line.startsWith('password=')) {
			const val = line.slice('password='.length).trim();
			if (val) {
				return val;
			}
		}
	}
	throw new Error('Не найден токен GitHub (выполните `git credential-manager github login` или задайте GITHUB_TOKEN).');
}

function sha256File(filePath) {
	const hash = crypto.createHash('sha256');
	hash.update(fs.readFileSync(filePath));
	return hash.digest('hex');
}

function buildReleaseBody(version, assetName, sha256, changelogSection) {
	const parts = [`## 1C-AGY Tools v${version}`, ''];
	if (changelogSection) {
		parts.push(changelogSection, '');
	}
	if (version === '0.9.74') {
		parts.push(
			'### Также вошло с предыдущего релиза на GitHub (`v0.9.72 → v0.9.74`)',
			'- **Волна 4B — Единый `Studio` редактор свойств объектов и конфигурации (`studioObjectEditorPanel.ts`, 100% `1C:EDT-first`, ADR-013):** полное ядро схемы/правил доступности и валидации по спецификации 1C:EDT 2026.2.2, Master-Detail редактор состава, `TypeDescription` Picker, `LocalString`, фильтр «Только изменённые (CFE)» и удаление 11 старых донорских файлов (`−15 143` LOC).',
			'- **Волна 4D — Zero-Java / Zero-`md-sparrow`:** удалены все 13 файлов Java-моста и `Portable JRE`; добавлен нативный парсер/мутатор табличных документов `Template.mxlx`.',
			'- **Сквозная поддержка светлой, тёмной и High Contrast тем VS Code:** живая синхронизация всех Webview-панелей, авто-тема превью «1С:Такси» без ручного тумблера и единая модель свойств (удалена дублирующая внешняя палитра).',
			'',
		);
	}
	const rawBase = 'https://raw.githubusercontent.com/fsdolab/1c-agy-tools/main/docs/images';
	parts.push(
		'### Новый интерфейс `1C-AGY Studio UI` (`v0.9.74`)',
		'',
		'| Тёмная тема (Studio Навигатор + Редактор форм) | Светлая тема VS Code Light+ |',
		'|---|---|',
		`| ![Studio Dark+](${rawBase}/hero-overview.png) | ![Studio Light+](${rawBase}/studio-light-theme.png) |`,
		'',
		'| Единый редактор объекта (Dark+) | Master-Detail состава и типов (Light+) |',
		'|---|---|',
		`| ![Object Editor Dark+](${rawBase}/studio-object-editor-dark.png) | ![Object Editor Light+](${rawBase}/studio-object-editor-light.png) |`,
		'',
		'### Установка `.vsix`',
		'',
		`1. Скачайте файл **\`${assetName}\`** из раздела **Assets** ниже.`,
		'2. В **VS Code** или **Antigravity IDE** откройте расширения (`Ctrl+Shift+X`) → меню **`...`** → **Install from VSIX…**.',
		'3. Откройте папку вашего проекта **1C:EDT** и нажмите иконку **1C-AGY Tools** на левой панели.',
		'',
		'> **100% `1C:EDT-first`, Zero-Java (`0% md-sparrow / JRE`) и Zero-OneScript (`0% vrunner`):** `1C-AGY Studio UI` со сквозной поддержкой светлой, тёмной и High Contrast тем VS Code, Studio-навигатор метаданных с цветными SVG-иконками, единый Studio-редактор свойств объектов и конфигурации, редактор форм `Form.form` (Условное оформление, Командный интерфейс, CFE `AdoptedFormEditorPage`), нативный редактор СКД + `QlDcs`, 10-вкладочный Конструктор запросов, нативный `Template.mxlx`, права ролей + RLS, предопределённые, ER-диаграммы, отладка RDBG, инкрементальная загрузка, Vanessa Automation (`direct`) и AI-фабрика работают нативно из коробки.',
		'',
		`SHA-256 (\`${assetName}\`): \`${sha256}\``,
	);
	return parts.join('\n');
}

async function githubApi(url, token, options = {}) {
	const res = await fetch(url, {
		...options,
		headers: {
			Accept: 'application/vnd.github+json',
			Authorization: `Bearer ${token}`,
			'X-GitHub-Api-Version': '2022-11-28',
			'User-Agent': '1c-agy-tools-release-script',
			...(options.headers || {}),
		},
	});
	const text = await res.text();
	let json = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {
		json = null;
	}
	if (!res.ok) {
		throw new Error(`GitHub API ${res.status} ${res.statusText}: ${json?.message || text.slice(0, 300)}`);
	}
	return json;
}

async function main() {
	const { name, version } = readPackageMeta();
	const tag = `v${version}`;
	const assetName = `${name}-${version}.vsix`;
	const vsixPath = explicitVsix
		? path.resolve(repoRoot, explicitVsix)
		: path.resolve(repoRoot, '..', `${name}.vsix`);

	if (!fs.existsSync(vsixPath)) {
		console.error(`[release-github] ОШИБКА: VSIX не найден по пути ${vsixPath}`);
		console.error('Сначала соберите пакет: npx @vscode/vsce package -o ..\\1c-agy-tools.vsix --no-dependencies --no-rewrite-relative-links --allow-missing-repository');
		process.exit(1);
	}

	const remoteUrl = runGit(['remote', 'get-url', remoteName]);
	const { owner, repo } = parseOwnerRepo(remoteUrl);
	const publicSha = runGit(['rev-parse', '--verify', `refs/heads/${publicBranch}`]);
	const sha256 = sha256File(vsixPath);
	const sizeMb = (fs.statSync(vsixPath).size / (1024 * 1024)).toFixed(2);
	const changelogSection = extractChangelogSection(version);
	const releaseBody = buildReleaseBody(version, assetName, sha256, changelogSection);

	console.log(`[release-github] Репозиторий: ${owner}/${repo}`);
	console.log(`[release-github] Тег: ${tag} -> ${publicBranch} (${publicSha.slice(0, 8)})`);
	console.log(`[release-github] VSIX: ${vsixPath} -> asset "${assetName}" (${sizeMb} MB)`);
	console.log(`[release-github] SHA-256: ${sha256}`);

	if (dryRun) {
		console.log('[release-github] --- PREVIEW RELEASE NOTES ---');
		console.log(releaseBody);
		console.log('[release-github] DRY-RUN УСПЕШЕН. Для реальной публикации передайте --publish');
		return;
	}

	const token = resolveGitHubToken();

	execFileSync('git', ['-C', repoRoot, 'tag', '-fa', tag, publicSha, '-m', `Release ${tag}`], { stdio: 'inherit' });
	console.log(`[release-github] Отправка тега ${tag} в ${remoteName}...`);
	execFileSync('git', ['-C', repoRoot, 'push', '-f', remoteName, `refs/tags/${tag}:refs/tags/${tag}`], { stdio: 'inherit' });

	const baseApi = `https://api.github.com/repos/${owner}/${repo}`;
	let release = null;
	try {
		release = await githubApi(`${baseApi}/releases/tags/${encodeURIComponent(tag)}`, token);
		console.log(`[release-github] Обновляем существующий GitHub Release #${release.id}...`);
		release = await githubApi(`${baseApi}/releases/${release.id}`, token, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: `1C-AGY Tools ${tag}`,
				body: releaseBody,
				draft: isDraft,
				prerelease: isPrerelease,
			}),
		});
	} catch {
		console.log(`[release-github] Создаём новый GitHub Release ${tag}...`);
		release = await githubApi(`${baseApi}/releases`, token, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				tag_name: tag,
				target_commitish: 'main',
				name: `1C-AGY Tools ${tag}`,
				body: releaseBody,
				draft: isDraft,
				prerelease: isPrerelease,
				make_latest: 'true',
			}),
		});
	}

	const existingAssets = Array.isArray(release.assets) ? release.assets : [];
	for (const a of existingAssets) {
		if (a.name === assetName) {
			console.log(`[release-github] Удаляем прежний ассет ${assetName} (id=${a.id})...`);
			await githubApi(`${baseApi}/releases/assets/${a.id}`, token, { method: 'DELETE' });
		}
	}

	const uploadBase = String(release.upload_url || '').replace(/\{[^}]+\}$/, '');
	const uploadUrl = `${uploadBase}?name=${encodeURIComponent(assetName)}`;
	console.log(`[release-github] Загрузка ${assetName} (${sizeMb} MB)...`);
	const buf = fs.readFileSync(vsixPath);
	const uploaded = await githubApi(uploadUrl, token, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/octet-stream',
			'Content-Length': String(buf.length),
		},
		body: buf,
	});

	console.log(`[release-github] ГОТОВО!`);
	console.log(`[release-github] Страница релиза: ${release.html_url}`);
	console.log(`[release-github] Прямая ссылка VSIX: ${uploaded.browser_download_url}`);
}

main().catch((err) => {
	console.error('[release-github] ОШИБКА:', err instanceof Error ? err.message : String(err));
	process.exit(1);
});
