/**
 * Регрессионный тест совместимости манифеста с Antigravity IDE (VS Code 1.107.0)
 * и правил упаковки @vscode/vsce (@types/vscode <= engines.vscode).
 * Запуск: npm run test:node
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

interface PackageManifest {
	engines?: {
		vscode?: string;
	};
	devDependencies?: Record<string, string>;
	contributes?: {
		configurationDefaults?: Record<string, Record<string, unknown>>;
	};
}

function parseSemverTuple(raw: string): [number, number, number] {
	const match = raw.trim().match(/^[\^~>=<\s]*(\d+)\.(\d+)(?:\.(\d+|x))?/i);
	assert.ok(match, `Не удалось разобрать semver-строку: "${raw}"`);
	const major = Number(match[1]);
	const minor = Number(match[2]);
	const patch = match[3] && match[3].toLowerCase() !== 'x' ? Number(match[3]) : 0;
	return [major, minor, patch];
}

function readPackageManifest(): PackageManifest {
	const packageJsonPath = path.resolve(__dirname, '../../../package.json');
	return JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as PackageManifest;
}

describe('manifestCompat', () => {
	test('engines.vscode совместим с Antigravity IDE (VS Code 1.107.0)', () => {
		const manifest = readPackageManifest();
		const engineSpec = manifest.engines?.vscode;
		assert.ok(engineSpec, 'В package.json отсутствует engines.vscode');
		const [major, minor, patch] = parseSemverTuple(engineSpec);
		const compatible = major < 1 || (major === 1 && (minor < 107 || (minor === 107 && patch === 0)));
		assert.ok(
			compatible,
			`engines.vscode "${engineSpec}" несовместим с Antigravity IDE (1.107.0)`
		);
	});

	test('@types/vscode не превышает engines.vscode на уровне major.minor', () => {
		const manifest = readPackageManifest();
		const engineSpec = manifest.engines?.vscode;
		const typesSpec = manifest.devDependencies?.['@types/vscode'];
		assert.ok(engineSpec, 'В package.json отсутствует engines.vscode');
		assert.ok(typesSpec, 'В package.json отсутствует devDependencies.@types/vscode');

		const [engineMajor, engineMinor] = parseSemverTuple(engineSpec);
		const [typeMajor, typeMinor] = parseSemverTuple(typesSpec);
		const valid = typeMajor < engineMajor || (typeMajor === engineMajor && typeMinor <= engineMinor);
		assert.ok(
			valid,
			`@types/vscode "${typesSpec}" новее engines.vscode "${engineSpec}" — vsce отклонит упаковку VSIX`
		);
	});

	test('configurationDefaults отключает ложную Unicode-подсветку кириллицы в [bsl] и [sdbl]', () => {
		const manifest = readPackageManifest();
		const defaults = manifest.contributes?.configurationDefaults;
		assert.ok(defaults, 'В package.json отсутствует contributes.configurationDefaults');
		for (const lang of ['[bsl]', '[sdbl]'] as const) {
			const langCfg = defaults[lang] as Record<string, unknown> | undefined;
			assert.ok(langCfg, `Отсутствует блок configurationDefaults.${lang}`);
			assert.equal(langCfg['editor.unicodeHighlight.ambiguousCharacters'], false);
			const allowedLocales = langCfg['editor.unicodeHighlight.allowedLocales'] as Record<string, unknown> | undefined;
			assert.equal(allowedLocales?.ru, true);
		}
	});
});
