import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { writeBuildFile } from '../../features/serviceFiles/serviceFilesCatalog';
import {
	AGT_HOOKS_REL_PATH,
	AGT_INFOBASE_LINKS_REL_PATH,
	AGT_PIPELINES_REL_PATH,
} from '../../shared/projectStateDir';

const extensionPath = path.resolve(__dirname, '../../..');

suite('служебные файлы: запись сборки', () => {
	test('unsuffixed build files and native AGY configs are created from templates', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-build-'));
		try {
			for (const rel of [
				'tools/VAParams.json',
				'tools/yaxunit.json',
				'tools/syntax-check-excludes.txt',
				AGT_INFOBASE_LINKS_REL_PATH,
				AGT_PIPELINES_REL_PATH,
				AGT_HOOKS_REL_PATH,
			]) {
				await writeBuildFile(root, rel, extensionPath);
				const text = await fs.readFile(path.join(root, rel), 'utf8');
				assert.ok(text.trim().length > 0, rel);
			}
			const links = JSON.parse(
				await fs.readFile(path.join(root, AGT_INFOBASE_LINKS_REL_PATH), 'utf8')
			) as { version?: number; links?: unknown[] };
			assert.strictEqual(links.version, 1);
			assert.ok(Array.isArray(links.links));
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});
});
