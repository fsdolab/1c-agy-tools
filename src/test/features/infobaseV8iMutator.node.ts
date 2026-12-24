import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	addInfobaseEntry,
	buildCreateInfobaseArgs,
	deleteInfobaseEntry,
	moveInfobaseFolder,
	parseV8iBuffer,
	updateInfobaseEntry,
} from '../../features/ibases/infobaseV8iMutator';
import { parseInfobaseList, readPlatformText } from '../../shared/runtime/platformLocator';

function withTempDir(fn: (dir: string) => void): void {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), '1c-v8i-mutator-'));
	try {
		fn(dir);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

test('infobaseV8iMutator: сохраняет UTF-8 BOM, CRLF, секции-папки и неизвестные ключи', () => {
	withTempDir((dir) => {
		const v8iPath = path.join(dir, 'ibases.v8i');
		const initialContent =
			'[Демо]\r\n' +
			'ID=00000000-0000-0000-0000-000000000001\r\n' +
			'OrderInList=-1\r\n' +
			'Folder=/\r\n' +
			'OrderInTree=1024\r\n' +
			'External=0\r\n' +
			'[DEMOAI27]\r\n' +
			'Connect=Srvr="127.0.0.1";Ref="DEMOAI27";\r\n' +
			'ID=00000000-0000-0000-0000-000000000002\r\n' +
			'Folder=/Демо\r\n' +
			'ClientConnectionSpeed=Normal\r\n' +
			'App=Auto\r\n' +
			'WA=1\r\n' +
			'CustomVendorKey=keep-me-intact\r\n';

		fs.writeFileSync(
			v8iPath,
			Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(initialContent, 'utf8')])
		);

		const added = addInfobaseEntry(v8iPath, {
			name: 'Песочница',
			connect: 'File="C:\\Bases\\Sandbox";',
			folder: '/Демо/Вложенная',
			version: '8.3.27',
			extraProperties: { DisableLocalSpeechToText: '1', Pwd: 'MUST_NOT_BE_WRITTEN' },
		});
		assert.equal(added.name, 'Песочница');
		assert.equal(added.folder, '/Демо/Вложенная');

		const rawAfterAdd = fs.readFileSync(v8iPath);
		assert.equal(rawAfterAdd[0], 0xef);
		assert.equal(rawAfterAdd[1], 0xbb);
		assert.equal(rawAfterAdd[2], 0xbf);

		const textAfterAdd = rawAfterAdd.subarray(3).toString('utf8');
		assert.ok(textAfterAdd.includes('\r\n'), 'CRLF сохранён');
		assert.ok(!/[^\r]\n/.test(textAfterAdd), 'нет одиночных LF');
		assert.ok(!textAfterAdd.includes('MUST_NOT_BE_WRITTEN'), 'пароль не попал в ibases.v8i');
		assert.ok(textAfterAdd.includes('CustomVendorKey=keep-me-intact'));
		assert.ok(textAfterAdd.includes('DisableLocalSpeechToText=1'));

		const doc = parseV8iBuffer(rawAfterAdd);
		const folderSection = doc.sections.find((s) => s.name === 'Демо');
		assert.ok(folderSection, 'секция-папка сохранена');
		assert.ok(doc.sections.some((s) => s.name === 'Вложенная'), 'создана промежуточная секция-папка');

		// updateInfobaseEntry сохраняет все старые ключи DEMOAI27
		const updated = updateInfobaseEntry(
			v8iPath,
			{ id: '00000000-0000-0000-0000-000000000002' },
			{ name: 'DEMOAI27-Dev', version: '8.3.27.1936' }
		);
		assert.equal(updated.name, 'DEMOAI27-Dev');
		const textAfterUpdate = fs.readFileSync(v8iPath).subarray(3).toString('utf8');
		assert.ok(textAfterUpdate.includes('CustomVendorKey=keep-me-intact'));
		assert.ok(textAfterUpdate.includes('ClientConnectionSpeed=Normal'));
		assert.ok(textAfterUpdate.includes('WA=1'));

		// moveInfobaseFolder
		const moved = moveInfobaseFolder(v8iPath, { name: 'Песочница' }, '/Архив');
		assert.equal(moved.folder, '/Архив');

		// deleteInfobaseEntry
		const deleted = deleteInfobaseEntry(v8iPath, { name: 'Песочница' });
		assert.equal(deleted, true);

		const parsed = parseInfobaseList(readPlatformText(v8iPath) ?? '');
		assert.deepEqual(
			parsed.map((e) => e.name),
			['DEMOAI27-Dev']
		);
	});
});

test('infobaseV8iMutator: блокирует изменение записей из CommonInfoBases (1cestart.cfg)', () => {
	withTempDir((dir) => {
		const personalPath = path.join(dir, 'ibases.v8i');
		const commonPath = path.join(dir, 'common.v8i');
		const cfgPath = path.join(dir, '1cestart.cfg');

		fs.writeFileSync(
			personalPath,
			Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('', 'utf8')])
		);
		fs.writeFileSync(
			commonPath,
			'[Корпоративная]\r\nConnect=Srvr="srv";Ref="corp";\r\nID=11111111-1111-1111-1111-111111111111\r\nFolder=/\r\n',
			'utf8'
		);
		// 1cestart.cfg может быть UTF-16LE с BOM
		const cfgBody = Buffer.from('CommonInfoBases=common.v8i\r\n', 'utf16le');
		fs.writeFileSync(cfgPath, Buffer.concat([Buffer.from([0xff, 0xfe]), cfgBody]));

		assert.throws(
			() =>
				updateInfobaseEntry(
					personalPath,
					{ name: 'Корпоративная', connect: 'Srvr="srv";Ref="corp";' },
					{ name: 'Переименованная' },
					{ startupDir: dir }
				),
			/CommonInfoBases/i
		);

		assert.throws(
			() =>
				deleteInfobaseEntry(
					personalPath,
					{ name: 'Корпоративная', connect: 'Srvr="srv";Ref="corp";' },
					{ startupDir: dir }
				),
			/CommonInfoBases/i
		);

		assert.throws(
			() =>
				addInfobaseEntry(
					commonPath,
					{ name: 'Новая', connect: 'File="C:\\ib";' },
					{ startupDir: dir }
				),
			/CommonInfoBases/i
		);
	});
});

test('infobaseV8iMutator: блокирует DEMOAI27-STR и строит CREATEINFOBASE', () => {
	withTempDir((dir) => {
		const v8iPath = path.join(dir, 'ibases.v8i');
		assert.throws(
			() =>
				addInfobaseEntry(v8iPath, {
					name: 'Сервисная',
					connect: 'Srvr="127.0.0.1";Ref="DEMOAI27-STR";',
				}),
			/STR/i
		);

		assert.throws(
			() =>
				buildCreateInfobaseArgs({
					connectionString: 'Srvr="127.0.0.1";Ref="DEMOAI27-STR";',
				}),
			/STR/i
		);

		const args = buildCreateInfobaseArgs({
			connectionString: 'File="C:\\Bases\\Fresh";',
			addInList: true,
			ibName: 'Fresh',
		});
		assert.deepEqual(args, [
			'CREATEINFOBASE',
			'File="C:\\Bases\\Fresh";',
			'/AddInList',
			'Fresh',
			'/DisableStartupDialogs',
		]);
	});
});

test('infobaseV8iMutator: санитизирует переводы строк в additionalParameters и сохраняет CRLF при round-trip', () => {
	withTempDir((dir) => {
		const v8iPath = path.join(dir, 'ibases.v8i');
		const added = addInfobaseEntry(v8iPath, {
			name: 'MultilineParams',
			connect: 'File="C:\\Bases\\Multiline";',
			additionalParameters: '/DisableStartupDialogs\n/UC testKey=1',
			extraProperties: { CustomProp: 'line1\r\nline2' },
		});
		assert.equal(added.name, 'MultilineParams');

		const raw = fs.readFileSync(v8iPath);
		const text = raw.subarray(3).toString('utf8');
		const onlyCrlf = !/[^\r]\n/.test(text) && !/\r(?!\n)/.test(text);
		assert.equal(onlyCrlf, true, 'в файле допустимы только CRLF');
		assert.ok(text.includes('AdditionalParameters=/DisableStartupDialogs /UC testKey=1'));
		assert.ok(text.includes('CustomProp=line1 line2'));

		const parsedDoc = parseV8iBuffer(raw);
		const section = parsedDoc.sections.find((s) => s.name === 'MultilineParams');
		assert.ok(section);
		assert.equal(
			section.properties.find((p) => p.key === 'AdditionalParameters')?.value,
			'/DisableStartupDialogs /UC testKey=1'
		);

		updateInfobaseEntry(
			v8iPath,
			{ name: 'MultilineParams' },
			{ additionalParameters: '/L ru\r\n/RunModeOrdinaryApplication' }
		);
		const updatedText = fs.readFileSync(v8iPath).subarray(3).toString('utf8');
		const updatedOnlyCrlf = !/[^\r]\n/.test(updatedText) && !/\r(?!\n)/.test(updatedText);
		assert.equal(updatedOnlyCrlf, true, 'после updateInfobaseEntry также только CRLF');
		assert.ok(updatedText.includes('AdditionalParameters=/L ru /RunModeOrdinaryApplication'));

		const parsedList = parseInfobaseList(readPlatformText(v8iPath) ?? '');
		assert.equal(parsedList.length, 1);
		assert.equal(parsedList[0].name, 'MultilineParams');
	});
});
