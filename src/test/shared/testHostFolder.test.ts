import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isExcludedFromLayout, setLayoutExclusions } from '../../shared/workspace/layoutScanner';

function stripJsoncComments(raw: string): string {
	let out = '';
	let inString = false;
	let escaped = false;
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		const next = raw[i + 1];
		if (inString) {
			out += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === '\\') {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			out += ch;
			continue;
		}
		if (ch === '/' && next === '/') {
			i += 2;
			while (i < raw.length && raw[i] !== '\n' && raw[i] !== '\r') {
				i++;
			}
			if (i < raw.length) {
				out += raw[i];
			}
			continue;
		}
		if (ch === '/' && next === '*') {
			i += 2;
			while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) {
				i++;
			}
			i++;
			continue;
		}
		out += ch;
	}
	return out;
}

function stripTrailingCommas(raw: string): string {
	let out = '';
	let inString = false;
	let escaped = false;
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (inString) {
			out += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === '\\') {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			out += ch;
			continue;
		}
		if (ch === ',') {
			let j = i + 1;
			while (j < raw.length && /\s/.test(raw[j])) {
				j++;
			}
			if (raw[j] === '}' || raw[j] === ']') {
				continue;
			}
		}
		out += ch;
	}
	return out;
}

function parseJsonc(raw: string): unknown {
	return JSON.parse(stripTrailingCommas(stripJsoncComments(raw)));
}

suite('папка хоста vscode-test', () => {
	const repository = path.resolve(__dirname, '../../..');

	teardown(() => {
		setLayoutExclusions(() => []);
	});

	test('каталоги фикстур с конфигурациями 1С исключены из обхода папки хоста', () => {
		const settings = parseJsonc(fs.readFileSync(path.join(repository, '.vscode', 'settings.json'), 'utf8')) as Record<string, unknown>;
		const exclude = settings['1c-agy-tools.artifacts.exclude'];
		assert.ok(Array.isArray(exclude));
		setLayoutExclusions(() => exclude as string[]);

		const fixtures = path.join(repository, 'src', 'test', 'fixtures');
		const projects = fs
			.readdirSync(fixtures, { recursive: true, encoding: 'utf8' })
			.filter((entry) => path.basename(entry) === 'Configuration.xml' || path.basename(entry) === 'Configuration.mdo')
			.map((entry) => path.dirname(path.join(fixtures, entry)));

		assert.ok(projects.length > 0);
		assert.deepStrictEqual(projects.filter((dir) => !isExcludedFromLayout(repository, dir)), []);
	});
});
