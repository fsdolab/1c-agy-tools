import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const testsDir = path.join(repoRoot, 'out', 'private', 'bsl', 'tests');

if (!fs.existsSync(testsDir)) {
	console.log('[test:pro] private module absent, skipped.');
	process.exit(0);
}

const includeBench = process.argv.includes('--bench');
const testFiles = fs
	.readdirSync(testsDir, { withFileTypes: true })
	.filter((entry) => entry.isFile() && entry.name.endsWith('.node.js'))
	.filter((entry) => includeBench || entry.name !== 'bslBenchmark.node.js')
	.map((entry) => path.join(testsDir, entry.name))
	.sort();

if (testFiles.length === 0) {
	console.log('[test:pro] private module absent, skipped.');
	process.exit(0);
}

const result = spawnSync(process.execPath, ['--test', ...testFiles], {
	cwd: repoRoot,
	stdio: 'inherit',
});

process.exit(result.status ?? 1);
