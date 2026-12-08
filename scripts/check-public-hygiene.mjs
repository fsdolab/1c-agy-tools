#!/usr/bin/env node
/**
 * Автоматический гигиенический сканер репозитория 1C-AGY Tools:
 * проверяет отсутствие секретов, .env-файлов, приватных ключей, локальных IP,
 * ссылок на внутренние классы/грамматики IDE и запрещённых для публикации путей.
 *
 * Режимы:
 *   node scripts/check-public-hygiene.mjs
 *   node scripts/check-public-hygiene.mjs --public
 *   node scripts/check-public-hygiene.mjs --public --dir <stagePath> [--extra-rules <path>]
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const args = process.argv.slice(2);
const publicMode = args.includes('--public');
const dirIdx = args.indexOf('--dir');
const scanDir = dirIdx >= 0 && args[dirIdx + 1] ? path.resolve(args[dirIdx + 1]) : process.cwd();
const extraIdx = args.indexOf('--extra-rules');
const extraRulesPath =
	extraIdx >= 0 && args[extraIdx + 1]
		? path.resolve(args[extraIdx + 1])
		: path.join(scanDir, '.hygiene-local.json');

const BINARY_EXTS = new Set([
	'.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.woff', '.woff2',
	'.ttf', '.otf', '.zip', '.tar', '.gz', '.vsix', '.jar', '.dll', '.exe', '.so', '.epf', '.erf', '.cf', '.cfe',
]);

const FORBIDDEN_FILE_PATTERNS = [
	{ name: 'LIVE_DOTENV', rx: /(^|\/)\.env(\.(?!example$)[^/]+)?$/i },
	{ name: 'PRIVATE_KEY_FILE', rx: /\.(pem|key|p12|pfx|jks|dpapi)$/i },
	{ name: 'LOGPASS_FILE', rx: /(^|\/)logpass\.txt$/i },
	{ name: 'SQLITE_DB', rx: /\.(db|sqlite|sqlite3)$/i },
	{ name: 'VSIX_PACKAGE', rx: /\.vsix$/i },
	{ name: 'LOCAL_HYGIENE_RULES', rx: /(^|\/)\.hygiene-local\.json$/i },
];

const SECRET_PATTERNS = [
	{ name: 'GOOGLE_API_KEY', rx: /AIza[0-9A-Za-z\-_]{35}/g },
	{ name: 'GITHUB_PAT', rx: /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/g },
	{ name: 'GITLAB_PAT', rx: /glpat-[A-Za-z0-9\-_]{15,}/g },
	{ name: 'OPENAI_KEY', rx: /sk-[A-Za-z0-9]{30,}/g },
	{ name: 'PRIVATE_KEY_HEADER', rx: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g },
	{ name: 'TELEGRAM_TOKEN', rx: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g },
	{ name: 'HARDCODED_BEARER', rx: /Bearer\s+[A-Za-z0-9\-_.]{25,}/g },
	{ name: 'DEMO_PASSWORD_LEAK', rx: /admin:12345678|rag_1c_password|secret_rag_password/gi },
];

const INTERNAL_DATA_PATTERNS = [
	{ name: 'INTERNAL_LAN_IP', rx: /\b192\.168\.\d{1,3}\.\d{1,3}\b/g },
];

function compileRuleList(items, defaultFlags = 'gi') {
	if (!Array.isArray(items)) {
		return [];
	}
	return items
		.filter((item) => item && typeof item.name === 'string' && typeof item.pattern === 'string')
		.map((item) => ({ name: item.name, rx: new RegExp(item.pattern, item.flags ?? defaultFlags) }));
}

function loadExtraRules(filePath) {
	if (!filePath || !fs.existsSync(filePath)) {
		return { forbiddenFiles: [], internalData: [], legacyBrand: [], legacyAllowlist: [] };
	}
	try {
		const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
		return {
			forbiddenFiles: compileRuleList(raw.forbiddenFiles, 'i'),
			internalData: compileRuleList(raw.internalData, 'gi'),
			legacyBrand: compileRuleList(raw.legacyBrand, 'gi'),
			legacyAllowlist: Array.isArray(raw.legacyAllowlist)
				? raw.legacyAllowlist.map((p) => new RegExp(p, 'i'))
				: [],
		};
	} catch (err) {
		console.error(`[hygiene] Ошибка чтения ${filePath}:`, err.message);
		process.exit(1);
	}
}

function normalizeRel(filePath) {
	return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

function collectFiles(rootDir) {
	const isGitRepo = fs.existsSync(path.join(rootDir, '.git'));
	if (isGitRepo && dirIdx < 0) {
		const raw = execFileSync('git', ['-C', rootDir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
			encoding: 'utf8',
		});
		const seen = new Set();
		const out = [];
		for (const item of raw.split('\0')) {
			if (!item) {
				continue;
			}
			const rel = normalizeRel(item);
			if (!seen.has(rel) && fs.existsSync(path.join(rootDir, rel))) {
				seen.add(rel);
				out.push(rel);
			}
		}
		return out;
	}
	const out = [];
	const walk = (cur) => {
		for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
			if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'out' || entry.name === 'dist') {
				continue;
			}
			const full = path.join(cur, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.isFile()) {
				out.push(normalizeRel(path.relative(rootDir, full)));
			}
		}
	};
	walk(rootDir);
	return out;
}

function loadPublicExcludes(rootDir) {
	const cfgPath = path.join(rootDir, '.github-exclude.json');
	if (!fs.existsSync(cfgPath)) {
		return [];
	}
	try {
		const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
		return Array.isArray(parsed.excludePaths) ? parsed.excludePaths.map(normalizeRel) : [];
	} catch {
		return [];
	}
}

function isExcludedInPublic(rel, excludes) {
	return excludes.some((ex) => rel === ex || rel.startsWith(`${ex}/`));
}

function scan() {
	const files = collectFiles(scanDir);
	const publicExcludes = loadPublicExcludes(scanDir);
	const extra = loadExtraRules(extraRulesPath);
	const allForbiddenFiles = [...FORBIDDEN_FILE_PATTERNS, ...extra.forbiddenFiles];
	const allInternalPatterns = [...INTERNAL_DATA_PATTERNS, ...extra.internalData];
	const violations = [];

	const selfRel = 'scripts/check-public-hygiene.mjs';

	for (const rel of files) {
		if (rel === selfRel) {
			continue;
		}
		if (!publicMode && rel === '.hygiene-local.json') {
			continue;
		}
		if (publicMode && isExcludedInPublic(rel, publicExcludes)) {
			violations.push({ file: rel, line: 0, rule: 'PUBLIC_EXCLUDED_PATH', snippet: 'Запрещённый для публичного GitHub путь' });
			continue;
		}
		for (const fp of allForbiddenFiles) {
			if (fp.rx.test(rel)) {
				violations.push({ file: rel, line: 0, rule: fp.name, snippet: `Запрещённый файл: ${rel}` });
			}
		}

		const ext = path.extname(rel).toLowerCase();
		if (BINARY_EXTS.has(ext)) {
			continue;
		}

		let content;
		try {
			content = fs.readFileSync(path.join(scanDir, rel), 'utf8');
		} catch {
			continue;
		}

		const lines = content.split(/\r?\n/);
		const checkInternalAndLegacy = publicMode || !isExcludedInPublic(rel, publicExcludes);

		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			const lineNo = i + 1;

			for (const p of SECRET_PATTERNS) {
				p.rx.lastIndex = 0;
				const m = p.rx.exec(line);
				if (m) {
					violations.push({
						file: rel,
						line: lineNo,
						rule: p.name,
						snippet: `${m[0].slice(0, 12)}... (masked)`,
					});
				}
			}

			if (checkInternalAndLegacy) {
				for (const p of allInternalPatterns) {
					p.rx.lastIndex = 0;
					const m = p.rx.exec(line);
					if (m) {
						violations.push({ file: rel, line: lineNo, rule: p.name, snippet: m[0] });
					}
				}

				if (extra.legacyBrand.length > 0 && !extra.legacyAllowlist.some((rx) => rx.test(line))) {
					for (const p of extra.legacyBrand) {
						p.rx.lastIndex = 0;
						const m = p.rx.exec(line);
						if (m) {
							violations.push({ file: rel, line: lineNo, rule: p.name, snippet: m[0] });
						}
					}
				}
			}
		}
	}

	console.log(`[hygiene] Проверено файлов: ${files.length} (режим: ${publicMode ? 'public' : 'repo'}, каталог: ${scanDir})`);
	if (violations.length > 0) {
		console.error(`[hygiene] НАЙДЕНО НАРУШЕНИЙ: ${violations.length}`);
		for (const v of violations.slice(0, 80)) {
			const loc = v.line > 0 ? `${v.file}:${v.line}` : v.file;
			console.error(`  [${v.rule}] ${loc} -> ${v.snippet}`);
		}
		if (violations.length > 80) {
			console.error(`  ... и ещё ${violations.length - 80}`);
		}
		process.exit(1);
	}
	console.log('[hygiene] OK: секреты, внутренние данные и запрещённые маркеры не обнаружены.');
}

scan();
