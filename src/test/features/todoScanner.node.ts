import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import Module from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

function escapeRegexChar(ch: string): string {
	return /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

function splitBraceAlternatives(inner: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < inner.length; i++) {
		const ch = inner[i];
		if (ch === '{') {
			depth += 1;
		} else if (ch === '}') {
			depth -= 1;
		} else if (ch === ',' && depth === 0) {
			parts.push(inner.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(inner.slice(start));
	return parts;
}

function globSegmentToRegexSource(pattern: string): string {
	let out = '';
	for (let i = 0; i < pattern.length; i++) {
		const ch = pattern[i];
		if (ch === '{') {
			let depth = 1;
			let j = i + 1;
			while (j < pattern.length && depth > 0) {
				if (pattern[j] === '{') {
					depth += 1;
				} else if (pattern[j] === '}') {
					depth -= 1;
				}
				j += 1;
			}
			if (depth === 0) {
				const inner = pattern.slice(i + 1, j - 1);
				const alts = splitBraceAlternatives(inner).map((alt) => globSegmentToRegexSource(alt));
				out += `(?:${alts.join('|')})`;
				i = j - 1;
				continue;
			}
		}
		if (pattern.startsWith('**/', i)) {
			out += '(?:.*/)?';
			i += 2;
			continue;
		}
		if (pattern.startsWith('/**', i)) {
			out += '(?:/.*)?';
			i += 2;
			continue;
		}
		if (pattern.startsWith('**', i)) {
			out += '.*';
			i += 1;
			continue;
		}
		if (ch === '*') {
			out += '[^/]*';
			continue;
		}
		if (ch === '?') {
			out += '[^/]';
			continue;
		}
		out += escapeRegexChar(ch);
	}
	return out;
}

function globMatches(relPath: string, pattern: string): boolean {
	const normalizedPath = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
	const normalizedPattern = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
	const regex = new RegExp(`^${globSegmentToRegexSource(normalizedPattern)}$`);
	return regex.test(normalizedPath);
}

const mockState = {
	config: new Map<string, unknown>(),
	readCount: 0,
	inFlightReads: 0,
	maxInFlightReads: 0,
	readDelayMs: 0,
};

function makeUri(fsPath: string) {
	const normalized = fsPath.replace(/\\/g, '/');
	return {
		scheme: 'file',
		fsPath,
		path: normalized,
		toString: () => `file://${normalized.startsWith('/') ? '' : '/'}${normalized}`,
	};
}

class MockRelativePattern {
	public readonly baseUri: ReturnType<typeof makeUri>;
	public readonly pattern: string;
	constructor(base: string | ReturnType<typeof makeUri>, pattern: string) {
		this.baseUri = typeof base === 'string' ? makeUri(base) : base;
		this.pattern = pattern;
	}
}

class MockEventEmitter<T> {
	private listeners = new Set<(e: T) => void>();
	public readonly event = (listener: (e: T) => void) => {
		this.listeners.add(listener);
		return { dispose: () => this.listeners.delete(listener) };
	};
	public fire(data: T): void {
		for (const listener of [...this.listeners]) {
			listener(data);
		}
	}
	public dispose(): void {
		this.listeners.clear();
	}
}

function collectFiles(dir: string, out: string[]): void {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			collectFiles(full, out);
		} else if (entry.isFile()) {
			out.push(full);
		}
	}
}

const mockVscode = {
	Uri: { file: makeUri },
	RelativePattern: MockRelativePattern,
	EventEmitter: MockEventEmitter,
	window: {
		createOutputChannel() {
			return {
				trace() {},
				debug() {},
				info() {},
				warn() {},
				error() {},
				appendLine() {},
				append() {},
				show() {},
				dispose() {},
			};
		},
	},
	languages: {
		match(selector: { pattern?: MockRelativePattern }, document: { uri: { fsPath: string } }) {
			if (!selector.pattern) {
				return 0;
			}
			const rel = path.relative(selector.pattern.baseUri.fsPath, document.uri.fsPath).replace(/\\/g, '/');
			if (rel.startsWith('..') || path.isAbsolute(rel)) {
				return 0;
			}
			return globMatches(rel, selector.pattern.pattern) ? 1 : 0;
		},
	},
	workspace: {
		get workspaceFolders() {
			return [];
		},
		getConfiguration(section?: string) {
			return {
				get<T>(key: string, defaultValue?: T): T {
					const fullKey = section ? `${section}.${key}` : key;
					if (mockState.config.has(fullKey)) {
						return mockState.config.get(fullKey) as T;
					}
					if (mockState.config.has(key)) {
						return mockState.config.get(key) as T;
					}
					return defaultValue as T;
				},
			};
		},
		async findFiles(include: MockRelativePattern, exclude?: string) {
			const allFiles: string[] = [];
			collectFiles(include.baseUri.fsPath, allFiles);
			const matched: Array<ReturnType<typeof makeUri>> = [];
			for (const filePath of allFiles) {
				const rel = path.relative(include.baseUri.fsPath, filePath).replace(/\\/g, '/');
				if (!globMatches(rel, include.pattern)) {
					continue;
				}
				if (exclude && globMatches(rel, exclude)) {
					continue;
				}
				matched.push(makeUri(filePath));
			}
			return matched;
		},
		fs: {
			async readFile(uri: { fsPath: string }) {
				mockState.readCount += 1;
				mockState.inFlightReads += 1;
				if (mockState.inFlightReads > mockState.maxInFlightReads) {
					mockState.maxInFlightReads = mockState.inFlightReads;
				}
				try {
					if (mockState.readDelayMs > 0) {
						await new Promise((resolve) => setTimeout(resolve, mockState.readDelayMs));
					}
					return await fsp.readFile(uri.fsPath);
				} finally {
					mockState.inFlightReads -= 1;
				}
			},
			async stat(uri: { fsPath: string }) {
				const s = await fsp.stat(uri.fsPath);
				return { mtime: s.mtimeMs, size: s.size };
			},
		},
	},
};

const nodeModule = Module as unknown as {
	_load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalLoad = nodeModule._load;
nodeModule._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
	if (request === 'vscode') {
		return mockVscode;
	}
	return originalLoad.call(this, request, parent, isMain);
};

const {
	clearTodoCache,
	DEFAULT_EXCLUDE,
	DEFAULT_INCLUDE,
	invalidateTodoCacheForUri,
	scanProjectTodos,
	scanWorkspaceForTodos,
	TODO_READ_BATCH_SIZE,
} = require('../../features/todo/todoEngine') as typeof import('../../features/todo/todoEngine');

function writeProjectFile(root: string, relPath: string, content: string): string {
	const full = path.join(root, relPath);
	fs.mkdirSync(path.dirname(full), { recursive: true });
	fs.writeFileSync(full, content, 'utf8');
	return full;
}

describe('todoScanner', () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-todo-scan-'));
		mockState.config.clear();
		mockState.readCount = 0;
		mockState.inFlightReads = 0;
		mockState.maxInFlightReads = 0;
		mockState.readDelayMs = 0;
		clearTodoCache();
	});

	afterEach(() => {
		clearTodoCache();
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it('excludes .os files and .agt/docs/metadata/node_modules/backups directories by default', async () => {
		assert.deepEqual(DEFAULT_INCLUDE, ['**/*.bsl', '**/*.md', '**/*.feature']);
		for (const dir of ['.agt', 'docs/metadata', 'node_modules', 'backups', 'out', '.git', 'vendor', 'build', 'oscript_modules']) {
			assert.ok(DEFAULT_EXCLUDE.includes(dir), `DEFAULT_EXCLUDE must include ${dir}`);
		}

		writeProjectFile(tempDir, 'src/Module.bsl', '// TODO: valid bsl task\n');
		writeProjectFile(tempDir, 'README.md', '- FIXME: valid md task\n');
		writeProjectFile(tempDir, 'features/test.feature', '# HACK: valid feature task\n');
		writeProjectFile(tempDir, 'scripts/ignored.os', '// TODO: should not scan os\n');
		writeProjectFile(tempDir, '.agt/cache.bsl', '// TODO: excluded .agt\n');
		writeProjectFile(tempDir, 'docs/metadata/Object.md', 'TODO: excluded docs/metadata\n');
		writeProjectFile(tempDir, 'node_modules/pkg/index.md', 'TODO: excluded node_modules\n');
		writeProjectFile(tempDir, 'backups/old.bsl', '// TODO: excluded backups\n');

		const result = await scanWorkspaceForTodos([{ root: tempDir, excludeDirs: [] }]);
		assert.deepEqual(result.roots, [tempDir]);
		assert.equal(result.entries.length, 3);

		for (const entry of result.entries) {
			assert.equal(entry.root, tempDir);
			assert.equal(typeof entry.line, 'number');
			assert.equal(typeof entry.tag, 'string');
			assert.equal(typeof entry.message, 'string');
			assert.equal(typeof entry.lineContent, 'string');
			assert.ok(entry.uri.fsPath.startsWith(tempDir));
		}
		assert.deepEqual(
			result.entries.map((e) => e.tag).sort(),
			['FIXME', 'HACK', 'TODO']
		);
	});

	it('merges user todo.exclude with DEFAULT_EXCLUDE', async () => {
		mockState.config.set('1c-agy-tools.todo.exclude', ['custom_ignored']);
		writeProjectFile(tempDir, 'src/Keep.bsl', '// TODO: keep\n');
		writeProjectFile(tempDir, 'custom_ignored/Skip.bsl', '// TODO: skip custom\n');
		writeProjectFile(tempDir, 'backups/SkipBackup.bsl', '// TODO: skip default backup\n');

		const entries = await scanProjectTodos({ root: tempDir, excludeDirs: [] });
		assert.equal(entries.length, 1);
		assert.equal(entries[0].message, 'keep');
	});

	it('caches parsed todos by URI + mtimeMs + size + tagsKey and invalidates on change/tags/API', async () => {
		const bslPath = writeProjectFile(tempDir, 'src/Cached.bsl', '// TODO: initial\n// NOTE: custom tag\n');
		const uri = makeUri(bslPath) as unknown as import('vscode').Uri;

		const first = await scanProjectTodos({ root: tempDir, excludeDirs: [] });
		assert.equal(first.length, 1);
		assert.equal(mockState.readCount, 1);

		// Cache hit on second scan without file changes
		const second = await scanProjectTodos({ root: tempDir, excludeDirs: [] });
		assert.equal(second.length, 1);
		assert.equal(mockState.readCount, 1);

		// Changing tagsKey invalidates cache hit
		mockState.config.set('1c-agy-tools.todo.tags', ['TODO', 'NOTE']);
		const withNote = await scanProjectTodos({ root: tempDir, excludeDirs: [] });
		assert.equal(withNote.length, 2);
		assert.equal(mockState.readCount, 2);

		// Explicit URI invalidation forces re-read
		invalidateTodoCacheForUri(uri);
		const afterInvalidate = await scanProjectTodos({ root: tempDir, excludeDirs: [] });
		assert.equal(afterInvalidate.length, 2);
		assert.equal(mockState.readCount, 3);

		// Modifying file mtime/size forces re-read automatically
		const future = new Date(Date.now() + 5000);
		fs.writeFileSync(bslPath, '// TODO: updated content\n', 'utf8');
		fs.utimesSync(bslPath, future, future);
		const afterEdit = await scanProjectTodos({ root: tempDir, excludeDirs: [] });
		assert.equal(afterEdit.length, 1);
		assert.equal(afterEdit[0].message, 'updated content');
		assert.equal(mockState.readCount, 4);
	});

	it('reads files in bounded concurrent batches (BATCH_SIZE = 16)', async () => {
		assert.equal(TODO_READ_BATCH_SIZE, 16);
		for (let i = 0; i < 40; i++) {
			writeProjectFile(tempDir, `src/Module_${String(i).padStart(2, '0')}.bsl`, `// TODO: item ${i}\n`);
		}
		mockState.readDelayMs = 15;

		const entries = await scanProjectTodos({ root: tempDir, excludeDirs: [] });
		assert.equal(entries.length, 40);
		assert.equal(mockState.readCount, 40);
		assert.ok(mockState.maxInFlightReads > 1, 'Expected concurrent batch reads');
		assert.ok(
			mockState.maxInFlightReads <= TODO_READ_BATCH_SIZE,
			`Expected <= ${TODO_READ_BATCH_SIZE} concurrent reads, got ${mockState.maxInFlightReads}`
		);
	});
});
