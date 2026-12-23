/**
 * Сборка расширения через esbuild: один бандл с встроенными зависимостями (minimatch, glob)
 * + browser bundle для webview-canvas (Cytoscape + ELK).
 * node_modules не нужен в VSIX.
 */
import * as esbuild from 'esbuild';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes('--watch');
const isProd = process.argv.includes('--prod') || process.env.NODE_ENV === 'production';
const sourcemap = isProd ? false : true;
const isPublicBuild = process.env.AGY_PUBLIC_BUILD === '1';

const srcTestDir = path.join(__dirname, 'src', 'test');
const testEntryPoints = fs.existsSync(srcTestDir)
	? fs.readdirSync(srcTestDir, { recursive: true })
		.filter((f) => typeof f === 'string' && (f.endsWith('.test.ts') || f.endsWith('.node.ts')))
		.map((f) => path.join(srcTestDir, f))
	: [];

const privateBslDir = path.join(__dirname, 'src', 'private', 'bsl');
const privateBslIndex = path.join(privateBslDir, 'index.ts');
const privateBslWorker = path.join(privateBslDir, 'bslIndexWorker.ts');
const privateBslTestsDir = path.join(privateBslDir, 'tests');
const hasPrivateBsl = !isPublicBuild && fs.existsSync(privateBslDir);
const privateTestEntryPoints = hasPrivateBsl && fs.existsSync(privateBslTestsDir)
	? fs.readdirSync(privateBslTestsDir, { recursive: true })
		.filter((f) => typeof f === 'string' && f.endsWith('.node.ts'))
		.map((f) => path.join(privateBslTestsDir, f))
	: [];

/**
 * Убирает прошлую сборку тестов.
 *
 * esbuild перезаписывает файлы, но не удаляет: тест, у которого исходника уже
 * нет, продолжал бы запускаться из out и падать на устаревших проверках.
 */
function cleanTestBuild() {
	fs.rmSync(path.join(__dirname, 'out', 'test'), { recursive: true, force: true });
}

function cleanPrivateBuild() {
	fs.rmSync(path.join(__dirname, 'out', 'private'), { recursive: true, force: true });
}

function cleanSourceMaps(dir) {
	if (!fs.existsSync(dir)) {
		return;
	}
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			cleanSourceMaps(fullPath);
		} else if (entry.isFile() && entry.name.endsWith('.js.map')) {
			fs.rmSync(fullPath, { force: true });
		}
	}
}

const extensionOptions = {
	entryPoints: [path.join(__dirname, 'src', 'extension.ts')],
	bundle: true,
	outfile: path.join(__dirname, 'out', 'extension.js'),
	platform: 'node',
	format: 'cjs',
	target: 'node20',
	external: ['vscode'],
	sourcemap,
	// Предпочтение CJS-сборок зависимостей для корректного бандлинга в format: 'cjs'
	mainFields: ['main', 'module'],
	// UMD-сборка jsonc-parser использует динамические require('./impl/…'),
	// которые esbuild не разворачивает — бандлим её ESM-вариант
	alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
};

const testOptions = {
	entryPoints: testEntryPoints,
	bundle: true,
	outbase: path.join(__dirname, 'src'),
	outdir: path.join(__dirname, 'out'),
	platform: 'node',
	format: 'cjs',
	target: 'node20',
	external: ['vscode'],
	sourcemap,
	mainFields: ['main', 'module'],
	alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
};

const edtScannerWorkerOptions = {
	entryPoints: [path.join(__dirname, 'src', 'features', 'metadata', 'edtScannerWorker.ts')],
	bundle: true,
	outfile: path.join(__dirname, 'out', 'features', 'metadata', 'edtScannerWorker.js'),
	platform: 'node',
	format: 'cjs',
	target: 'node20',
	sourcemap,
	mainFields: ['main', 'module'],
};

const compareScanWorkerOptions = {
	entryPoints: [path.join(__dirname, 'src', 'features', 'compare', 'compareScanWorker.ts')],
	bundle: true,
	outfile: path.join(__dirname, 'out', 'features', 'compare', 'compareScanWorker.js'),
	platform: 'node',
	format: 'cjs',
	target: 'node20',
	sourcemap,
	mainFields: ['main', 'module'],
};

const erCanvasOptions = {
	entryPoints: [path.join(__dirname, 'src', 'webviews', 'metadataErCanvas', 'index.ts')],
	bundle: true,
	outfile: path.join(__dirname, 'out', 'webviews', 'metadataErCanvas', 'index.js'),
	platform: 'browser',
	format: 'iife',
	target: ['es2022', 'chrome120'],
	sourcemap,
	logLevel: 'info',
	define: { 'process.env.NODE_ENV': '"production"' },
	loader: { '.js': 'js' },
};

const privateIndexOptions = hasPrivateBsl && fs.existsSync(privateBslIndex)
	? {
		entryPoints: [privateBslIndex],
		bundle: true,
		outfile: path.join(__dirname, 'out', 'private', 'bsl', 'index.js'),
		platform: 'node',
		format: 'cjs',
		target: 'node20',
		external: ['vscode'],
		sourcemap,
		mainFields: ['main', 'module'],
		alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
	}
	: undefined;

const privateWorkerOptions = hasPrivateBsl && fs.existsSync(privateBslWorker)
	? {
		entryPoints: [privateBslWorker],
		bundle: true,
		outfile: path.join(__dirname, 'out', 'private', 'bsl', 'bslIndexWorker.js'),
		platform: 'node',
		format: 'cjs',
		target: 'node20',
		sourcemap,
		mainFields: ['main', 'module'],
	}
	: undefined;

const privateTestsOptions = privateTestEntryPoints.length > 0
	? {
		entryPoints: privateTestEntryPoints,
		bundle: true,
		outbase: path.join(__dirname, 'src'),
		outdir: path.join(__dirname, 'out'),
		platform: 'node',
		format: 'cjs',
		target: 'node20',
		external: ['vscode'],
		sourcemap,
		mainFields: ['main', 'module'],
		alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
	}
	: undefined;

cleanPrivateBuild();
if (isProd) {
	cleanSourceMaps(path.join(__dirname, 'out'));
}

if (watch) {
	const extCtx = await esbuild.context(extensionOptions);
	await extCtx.watch();
	const scannerWorkerCtx = await esbuild.context(edtScannerWorkerOptions);
	await scannerWorkerCtx.watch();
	const compareWorkerCtx = await esbuild.context(compareScanWorkerOptions);
	await compareWorkerCtx.watch();
	const erCtx = await esbuild.context(erCanvasOptions);
	await erCtx.watch();
	if (testEntryPoints.length > 0) {
		cleanTestBuild();
		const testCtx = await esbuild.context(testOptions);
		await testCtx.watch();
	}
	for (const opts of [privateIndexOptions, privateWorkerOptions, privateTestsOptions]) {
		if (opts) {
			const ctx = await esbuild.context(opts);
			await ctx.watch();
		}
	}
	console.log('watching...');
} else {
	await esbuild.build(extensionOptions);
	await esbuild.build(edtScannerWorkerOptions);
	await esbuild.build(compareScanWorkerOptions);
	await esbuild.build(erCanvasOptions);
	if (testEntryPoints.length > 0) {
		cleanTestBuild();
		await esbuild.build(testOptions);
	}
	for (const opts of [privateIndexOptions, privateWorkerOptions, privateTestsOptions]) {
		if (opts) {
			await esbuild.build(opts);
		}
	}
}
