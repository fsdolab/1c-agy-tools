#!/usr/bin/env node
/**
 * Безопасная публикация чистого среза 1C-AGY Tools в публичный GitHub (ветка github-public -> github/main)
 * без раскрытия внутренней истории коммитов локального GitLab (origin).
 *
 * Использование:
 *   node scripts/publish-github.mjs --dry-run
 *   node scripts/publish-github.mjs --prepare-branch [--orphan] [-m "Сообщение"]
 *   node scripts/publish-github.mjs --push [--remote github] [--branch main] [--orphan] [--force] [-m "Сообщение"]
 *
 * По умолчанию (без --push) запускается в режиме --dry-run:
 *   1. Формирует чистый staging-срез файлов без путей из .github-exclude.json и запрещённых паттернов.
 *   2. Прогоняет жёсткий гейт scripts/check-public-hygiene.mjs --public --dir <stage>.
 *   3. Выводит сводку файлов и исключений, не изменяя ветки и не отправляя данные в сеть.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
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

const doPush = args.includes('--push');
const prepareBranch = args.includes('--prepare-branch');
const dryRun = args.includes('--dry-run') || (!doPush && !prepareBranch);
const forceOrphan = args.includes('--orphan');
const forcePush = args.includes('--force');
const allowDirty = args.includes('--allow-dirty');
const keepStage = args.includes('--keep-stage');
const remoteName = getArgValue('--remote', 'github');
const targetBranch = getArgValue('--branch', 'main');
const localPublicBranch = getArgValue('--local-branch', 'github-public');
const customMessage = getArgValue('--message', getArgValue('-m', ''));

const ALWAYS_EXCLUDE_PATTERNS = [
	/(^|\/)\.env(\.(?!example$)[^/]+)?$/i,
	/\.(db|sqlite|sqlite3|vsix|pem|key|p12|pfx|jks|dpapi|pyc)$/i,
	/(^|\/)__pycache__(\/|$)/i,
	/(^|\/)logpass\.txt$/i,
	/(^|\/)\.gemini(\/|$)/i,
	/(^|\/)\.agents(\/|$)/i,
	/(^|\/)\.cursor(\/|$)/i,
	/(^|\/)(?:src|resources|docs)\/private(\/|$)/i,
	/(^|\/)resources\/brand(\/|$)/i,
	/(^|\/)\.github\/FUNDING\.yml$/i,
];

function normalizeRel(filePath) {
	return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

function runGit(gitArgs, options = {}) {
	return execFileSync('git', ['-C', repoRoot, ...gitArgs], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		...options,
	});
}

function loadPublicExcludes() {
	const cfgPath = path.join(repoRoot, '.github-exclude.json');
	if (!fs.existsSync(cfgPath)) {
		return [];
	}
	const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
	return Array.isArray(parsed.excludePaths) ? parsed.excludePaths.map(normalizeRel) : [];
}

function shouldExclude(rel, excludes) {
	if (excludes.some((ex) => rel === ex || rel.startsWith(`${ex}/`))) {
		return true;
	}
	return ALWAYS_EXCLUDE_PATTERNS.some((rx) => rx.test(rel));
}

function collectSourceFiles(includeUntracked) {
	const gitArgs = includeUntracked
		? ['ls-files', '-z', '--cached', '--others', '--exclude-standard']
		: ['ls-files', '-z'];
	const raw = runGit(gitArgs);
	const seen = new Set();
	const result = [];
	for (const item of raw.split('\0')) {
		if (!item) {
			continue;
		}
		const rel = normalizeRel(item);
		if (!seen.has(rel) && fs.existsSync(path.join(repoRoot, rel))) {
			seen.add(rel);
			result.push(rel);
		}
	}
	return result.sort();
}

function collectExecutableFiles() {
	const raw = runGit(['ls-files', '-s', '-z']);
	const execSet = new Set();
	for (const entry of raw.split('\0')) {
		if (!entry) {
			continue;
		}
		const tabIdx = entry.indexOf('\t');
		if (tabIdx < 0) {
			continue;
		}
		const meta = entry.slice(0, tabIdx);
		if (meta.startsWith('100755 ')) {
			execSet.add(normalizeRel(entry.slice(tabIdx + 1)));
		}
	}
	return execSet;
}

function readPackageVersion() {
	try {
		const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
		return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
	} catch {
		return '0.0.0';
	}
}

function main() {
	const statusOut = runGit(['status', '--porcelain']).trim();
	if ((doPush || prepareBranch) && statusOut && !allowDirty) {
		console.error('[publish-github] ОШИБКА: в рабочей копии есть незакоммиченные изменения.');
		console.error('Сначала закоммитьте изменения в основную ветку (локальный GitLab) или передайте --allow-dirty.');
		process.exit(1);
	}
	if (dryRun && statusOut) {
		console.log('[publish-github] Примечание: в рабочей копии есть незакоммиченные файлы — dry-run проверяет текущее состояние (включая новые неотслеживаемые файлы).');
	}

	const boundaryScript = path.resolve(repoRoot, '..', 'scripts', 'check-boundary.mjs');
	if (fs.existsSync(boundaryScript)) {
		console.log('[publish-github] Проверка Default-Deny границы Open vs Private (check-boundary.mjs)...');
		execFileSync(process.execPath, [boundaryScript], { stdio: 'inherit' });
	}

	const excludes = loadPublicExcludes();
	const sourceFiles = collectSourceFiles(dryRun || allowDirty);

	const included = [];
	const excluded = [];
	for (const rel of sourceFiles) {
		if (shouldExclude(rel, excludes)) {
			excluded.push(rel);
		} else {
			included.push(rel);
		}
	}

	const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), '1c-agy-tools-github-stage-'));
	const tmpIndex = path.join(os.tmpdir(), `1c-agy-tools-github-index-${Date.now()}-${process.pid}`);

	try {
		for (const rel of included) {
			const src = path.join(repoRoot, rel);
			const dst = path.join(stageDir, rel);
			fs.mkdirSync(path.dirname(dst), { recursive: true });
			fs.copyFileSync(src, dst);
		}

		console.log(`[publish-github] Staging-каталог: ${stageDir}`);
		console.log(`[publish-github] Включено файлов: ${included.length}, исключено: ${excluded.length}`);
		if (excluded.length > 0) {
			const preview = excluded.slice(0, 20);
			console.log('[publish-github] Примеры исключённых файлов:');
			for (const ex of preview) {
				console.log(`  - ${ex}`);
			}
			if (excluded.length > preview.length) {
				console.log(`  ... и ещё ${excluded.length - preview.length}`);
			}
		}

		// Жёсткий гейт публичной гигиены на staging-срезе (с подключением локальных правил, если есть)
		console.log('[publish-github] Запуск жёсткой проверки check-public-hygiene.mjs --public ...');
		const hygieneArgs = [path.join(repoRoot, 'scripts', 'check-public-hygiene.mjs'), '--public', '--dir', stageDir];
		const localRulesFile = path.join(repoRoot, '.hygiene-local.json');
		if (fs.existsSync(localRulesFile)) {
			hygieneArgs.push('--extra-rules', localRulesFile);
		}
		execFileSync(process.execPath, hygieneArgs, { stdio: 'inherit' });

		if (dryRun) {
			console.log('[publish-github] DRY-RUN УСПЕШЕН: срез полностью готов к публикации на GitHub.');
			console.log(`[publish-github] Для подготовки локальной ветки: npm run publish:github -- --prepare-branch`);
			console.log(`[publish-github] Для реальной публикации:       npm run publish:github -- --push --remote ${remoteName} --branch ${targetBranch}`);
			return;
		}

		// Собираем дерево в изолированном GIT_INDEX_FILE без изменения рабочей копии main
		const gitEnv = {
			...process.env,
			GIT_INDEX_FILE: tmpIndex,
			GIT_WORK_TREE: stageDir,
		};
		// stageDir уже содержит строго отфильтрованный список файлов (прошедший check-public-hygiene),
		// поэтому используем -f, чтобы не потерять tracked-файлы вроде CHANGELOG.md или .vscode/settings.json
		execFileSync('git', [`--git-dir=${path.join(repoRoot, '.git')}`, `--work-tree=${stageDir}`, 'add', '-f', '-A'], {
			env: gitEnv,
			stdio: 'inherit',
		});
		// Сохраняем POSIX-бит исполняемости (100755) из основного индекса при публикации с Windows
		const execFiles = collectExecutableFiles();
		const includedExec = included.filter((rel) => execFiles.has(rel));
		if (includedExec.length > 0) {
			execFileSync('git', [`--git-dir=${path.join(repoRoot, '.git')}`, 'update-index', '--chmod=+x', '--', ...includedExec], {
				env: gitEnv,
				stdio: 'inherit',
			});
		}
		const treeSha = execFileSync('git', [`--git-dir=${path.join(repoRoot, '.git')}`, 'write-tree'], {
			env: gitEnv,
			encoding: 'utf8',
		}).trim();

		const publicRef = `refs/heads/${localPublicBranch}`;
		let parentSha = '';
		if (!forceOrphan) {
			try {
				parentSha = runGit(['rev-parse', '--verify', publicRef]).trim();
			} catch {
				parentSha = '';
			}
		}

		let commitSha = parentSha;
		let sameTree = false;
		if (parentSha) {
			const parentTree = runGit(['rev-parse', `${parentSha}^{tree}`]).trim();
			sameTree = parentTree === treeSha;
		}

		if (sameTree) {
			console.log(`[publish-github] Дерево файлов в ${localPublicBranch} не изменилось (${commitSha.slice(0, 8)}).`);
		} else {
			const version = readPackageVersion();
			const commitMsg = customMessage || `chore(release): publish v${version} to GitHub`;
			const commitArgs = ['commit-tree', treeSha, '-m', commitMsg];
			if (parentSha) {
				commitArgs.splice(2, 0, '-p', parentSha);
			}
			commitSha = runGit(commitArgs).trim();
			runGit(['update-ref', publicRef, commitSha]);
			console.log(`[publish-github] Создан чистый коммит ${commitSha.slice(0, 8)} в ветке ${localPublicBranch} (${parentSha ? 'инкрементальный' : 'orphan'}).`);
		}

		if (prepareBranch && !doPush) {
			console.log(`[publish-github] Локальная ветка ${localPublicBranch} готова к отправке в GitHub (без сетевого push).`);
			console.log(`[publish-github] Команда отправки: git push ${remoteName} ${localPublicBranch}:${targetBranch}`);
			return;
		}

		// Проверяем целевой remote перед отправкой
		let remoteUrl = '';
		try {
			remoteUrl = runGit(['remote', 'get-url', remoteName]).trim();
		} catch {
			console.error(`[publish-github] ОШИБКА: remote "${remoteName}" не настроен.`);
			console.error(`Добавьте его командой: git remote add ${remoteName} https://github.com/fsdolab/1c-agy-tools.git`);
			process.exit(1);
		}
		const isGitHubHost = /^(https:\/\/github\.com\/|git@github\.com:)/i.test(remoteUrl);
		const isPrivateNet = /\b(127\.0\.0\.1|localhost|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+)\b/i.test(remoteUrl);
		if (!isGitHubHost || isPrivateNet) {
			console.error(`[publish-github] ОШИБКА БЕЗОПАСНОСТИ: remote "${remoteName}" должен указывать на github.com (текущий URL: ${remoteUrl})`);
			process.exit(1);
		}
		if (!args.includes('--allow-any-owner') && !/github\.com[:/]fsdolab\//i.test(remoteUrl)) {
			console.error(`[publish-github] ОШИБКА БЕЗОПАСНОСТИ: remote "${remoteName}" не относится к организации fsdolab (${remoteUrl}). Передайте --allow-any-owner, если это осознанно.`);
			process.exit(1);
		}

		const pushArgs = ['push', remoteName, `${publicRef}:refs/heads/${targetBranch}`];
		if (forcePush) {
			pushArgs.splice(1, 0, '--force-with-lease');
		}
		console.log(`[publish-github] Отправка в ${remoteName} (${remoteUrl}) -> ${targetBranch}...`);
		execFileSync('git', ['-C', repoRoot, ...pushArgs], { stdio: 'inherit' });
		console.log('[publish-github] Публикация в GitHub успешно завершена!');
	} finally {
		if (fs.existsSync(tmpIndex)) {
			try {
				fs.rmSync(tmpIndex, { force: true });
			} catch {
				// ignore cleanup failure
			}
		}
		if (!keepStage && fs.existsSync(stageDir)) {
			try {
				fs.rmSync(stageDir, { recursive: true, force: true });
			} catch {
				// ignore cleanup failure
			}
		}
	}
}

main();
