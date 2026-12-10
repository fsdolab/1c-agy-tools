import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	assertSafeDevIbConnection,
	buildIncrementalLoadDesignerArgs,
	decodeGitQuotedPath,
	formatLoadConfigFilesList,
	formatRelativePathFor1cv8,
	groupChangedFilesBy1CSource,
	is1CMetadataSourceFile,
	maskDesignerArgsForLog,
	parseChangedFilesListText,
	parseGitDiffNameStatus,
	parseGitPorcelainStatus,
} from '../../features/configuration/incrementalSyncCore';

test('decodeGitQuotedPath: декодирует октальный UTF-8, кавычки, бэкслэши и обычные пути', () => {
	assert.equal(
		decodeGitQuotedPath('"DEMOAI27/src/Documents/\\320\\227\\320\\260\\320\\272\\320\\260\\320\\267/Form.form"'),
		'DEMOAI27/src/Documents/Заказ/Form.form'
	);
	assert.equal(
		decodeGitQuotedPath('"src/CommonModules/Test\\"Quote\\\\Slash\\tTab\\nLine.bsl"'),
		'src/CommonModules/Test"Quote\\Slash\tTab\nLine.bsl'
	);
	assert.equal(
		decodeGitQuotedPath('DEMOAI27/src/Documents/Order/Order.mdo'),
		'DEMOAI27/src/Documents/Order/Order.mdo'
	);
});

test('parseGitPorcelainStatus: разбирает M, ??, D, переименования R old -> new и октальную кириллицу', () => {
	const porcelain = [
		' M src/CommonModules/Module.bsl',
		'?? "src/Documents/\\320\\227\\320\\260\\320\\272\\320\\260\\320\\267/ObjectModule.bsl"',
		'D  src/Catalogs/OldCatalog/OldCatalog.mdo',
		'R  src/Catalogs/Old.mdo -> "src/Catalogs/\\320\\235\\320\\276\\320\\262\\321\\213\\320\\271.mdo"',
		'RM "src/Old \\"A\\".bsl" -> src/NewA.bsl',
	].join('\n');

	const entries = parseGitPorcelainStatus(porcelain);
	assert.deepEqual(entries, [
		{ status: 'M', relativePath: 'src/CommonModules/Module.bsl', deleted: false },
		{ status: '??', relativePath: 'src/Documents/Заказ/ObjectModule.bsl', deleted: false },
		{ status: 'D', relativePath: 'src/Catalogs/OldCatalog/OldCatalog.mdo', deleted: true },
		{ status: 'R', relativePath: 'src/Catalogs/Новый.mdo', deleted: false },
		{ status: 'RM', relativePath: 'src/NewA.bsl', deleted: false },
	]);
});

test('parseGitDiffNameStatus: разбирает изменения от HEAD~1 включая переименования', () => {
	const diffOut = [
		'M\tsrc/CommonModules/Тест/Module.bsl',
		'A\t"src/Documents/\\320\\227\\320\\260\\320\\272\\320\\260\\320\\267/Form.form"',
		'D\tsrc/Catalogs/Deleted.mdo',
		'R100\tsrc/Old.bsl\tsrc/New.bsl',
	].join('\n');

	assert.deepEqual(parseGitDiffNameStatus(diffOut), [
		{ status: 'M', relativePath: 'src/CommonModules/Тест/Module.bsl', deleted: false },
		{ status: 'A', relativePath: 'src/Documents/Заказ/Form.form', deleted: false },
		{ status: 'D', relativePath: 'src/Catalogs/Deleted.mdo', deleted: true },
		{ status: 'R', relativePath: 'src/New.bsl', deleted: false },
	]);
});

test('parseChangedFilesListText: игнорирует пустые строки, комментарии и дедуплицирует пути', () => {
	const text = [
		'\uFEFF# Комментарий',
		'',
		'   ',
		'DEMOAI27/src/Documents/Order.mdo',
		'./DEMOAI27\\src\\Documents\\Order.mdo',
		'  # Вложенный комментарий',
		'"DEMOAI27/src/Documents/\\320\\227\\320\\260\\320\\272\\320\\260\\320\\267/Form.form"',
		'DEMOAI27/src/Documents/order.mdo',
	].join('\r\n');

	assert.deepEqual(parseChangedFilesListText(text, true), [
		'DEMOAI27/src/Documents/Order.mdo',
		'DEMOAI27/src/Documents/Заказ/Form.form',
	]);
	assert.deepEqual(parseChangedFilesListText(text, false), [
		'DEMOAI27/src/Documents/Order.mdo',
		'DEMOAI27/src/Documents/Заказ/Form.form',
		'DEMOAI27/src/Documents/order.mdo',
	]);
});

test('is1CMetadataSourceFile: допускает исходники 1С и исключает служебные файлы', () => {
	assert.equal(is1CMetadataSourceFile('Documents/Заказ/Ext/ObjectModule.bsl'), true);
	assert.equal(is1CMetadataSourceFile('src/Documents/Заказ/Forms/Форма/Form.form'), true);
	assert.equal(is1CMetadataSourceFile('Roles/ПолныеПрава/Ext/Rights.rights'), true);
	assert.equal(is1CMetadataSourceFile('Templates/Макет/Ext/Template.mxlx'), true);
	assert.equal(is1CMetadataSourceFile('Templates/Схема/Ext/Template.dcs'), true);
	assert.equal(is1CMetadataSourceFile('ConfigDumpInfo.xml'), false);
	assert.equal(is1CMetadataSourceFile('xml/ConfigDumpInfo.xml'), false);
	assert.equal(is1CMetadataSourceFile('.project'), false);
	assert.equal(is1CMetadataSourceFile('DT-INF/PROJECT.PMF'), false);
	assert.equal(is1CMetadataSourceFile('.gitlab-ci.yml'), false);
	assert.equal(is1CMetadataSourceFile('.1cpt/changed-files.txt'), false);
});

test('groupChangedFilesBy1CSource: разделяет xml-cfg, xml-cfe, edt-cfg, edt-cfe и выбирает самый глубокий корень', () => {
	const roots = [
		{ kind: 'xml-cfg' as const, rootPath: 'D:\\work\\xml' },
		{ kind: 'xml-cfe' as const, rootPath: 'D:\\work\\xml\\ext\\MainExt', extensionName: 'ОсновноеРасширение' },
		{ kind: 'edt-cfg' as const, rootPath: 'D:\\work\\DEMOAI27\\cfg' },
		{ kind: 'edt-cfe' as const, rootPath: 'D:\\work\\DEMOAI27\\cfe\\osn', extensionName: 'ОсновноеРасширение' },
	];

	const files = [
		'D:\\work\\xml\\Documents\\Заказ.xml',
		'D:\\work\\xml\\ext\\MainExt\\CommonModules\\Тест\\Ext\\Module.bsl',
		'D:\\work\\DEMOAI27\\cfg\\src\\Catalogs\\Товары\\Товары.mdo',
		'D:\\work\\DEMOAI27\\cfe\\osn\\src\\Documents\\Заказ\\Forms\\Форма\\Module.bsl',
		'D:\\work\\README.md',
	];

	const groups = groupChangedFilesBy1CSource(files, roots);
	assert.equal(groups.length, 4);

	assert.deepEqual(groups[0], {
		targetKind: 'xml-cfg',
		sourceRoot: 'D:\\work\\xml',
		files: [{ absolutePath: 'D:\\work\\xml\\Documents\\Заказ.xml', relativeToSourceRoot: 'Documents/Заказ.xml' }],
	});
	assert.deepEqual(groups[1], {
		targetKind: 'xml-cfe',
		sourceRoot: 'D:\\work\\xml\\ext\\MainExt',
		extensionName: 'ОсновноеРасширение',
		files: [
			{
				absolutePath: 'D:\\work\\xml\\ext\\MainExt\\CommonModules\\Тест\\Ext\\Module.bsl',
				relativeToSourceRoot: 'CommonModules/Тест/Ext/Module.bsl',
			},
		],
	});
	assert.deepEqual(groups[2], {
		targetKind: 'edt-cfg',
		sourceRoot: 'D:\\work\\DEMOAI27\\cfg',
		files: [
			{
				absolutePath: 'D:\\work\\DEMOAI27\\cfg\\src\\Catalogs\\Товары\\Товары.mdo',
				relativeToSourceRoot: 'src/Catalogs/Товары/Товары.mdo',
			},
		],
	});
	assert.deepEqual(groups[3], {
		targetKind: 'edt-cfe',
		sourceRoot: 'D:\\work\\DEMOAI27\\cfe\\osn',
		extensionName: 'ОсновноеРасширение',
		files: [
			{
				absolutePath: 'D:\\work\\DEMOAI27\\cfe\\osn\\src\\Documents\\Заказ\\Forms\\Форма\\Module.bsl',
				relativeToSourceRoot: 'src/Documents/Заказ/Forms/Форма/Module.bsl',
			},
		],
	});

	const winGroups = groupChangedFilesBy1CSource(
		['D:\\work\\xml\\Documents\\Заказ.xml'],
		[roots[0]],
		{ pathSeparator: '\\' }
	);
	assert.equal(winGroups[0].files[0].relativeToSourceRoot, 'Documents\\Заказ.xml');
	assert.equal(formatRelativePathFor1cv8('Documents/Заказ.xml', 'win32'), 'Documents\\Заказ.xml');
	assert.equal(formatRelativePathFor1cv8('Documents\\Заказ.xml', 'linux'), 'Documents/Заказ.xml');
});

test('formatLoadConfigFilesList: формирует CRLF список без дубликатов', () => {
	const content = formatLoadConfigFilesList(
		['Documents\\Заказ.xml', './Documents\\Заказ.xml', 'CommonModules\\Тест\\Ext\\Module.bsl'],
		{ caseInsensitive: true }
	);
	assert.equal(content, 'Documents\\Заказ.xml\r\nCommonModules\\Тест\\Ext\\Module.bsl');
});

test('assertSafeDevIbConnection: блокирует DEMOAI27-STR, *-STR и SYNC_IB_CONNECTION, пропускает DEMOAI27', () => {
	assert.doesNotThrow(() => {
		assertSafeDevIbConnection(
			'Srvr="127.0.0.1";Ref="DEMOAI27";',
			'Srvr="127.0.0.1";Ref="DEMOAI27-STR";'
		);
	});

	assert.throws(() => assertSafeDevIbConnection(''), /DEV_IB_CONNECTION/);
	assert.throws(() => assertSafeDevIbConnection('Srvr="127.0.0.1";Ref="DEMOAI27-STR";'), /DEMOAI27-STR/);
	assert.throws(() => assertSafeDevIbConnection('127.0.0.1\\AnyBase-str'), /-STR/);
	assert.throws(
		() => assertSafeDevIbConnection('Srvr="127.0.0.1";Ref="DEMOAI27";', '/S 127.0.0.1\\DEMOAI27'),
		/SYNC_IB_CONNECTION/
	);
});

test('buildIncrementalLoadDesignerArgs и maskDesignerArgsForLog: конфигурация, расширение, UpdateDBCfg и маскирование /P', () => {
	const cfgArgs = buildIncrementalLoadDesignerArgs({
		connectionString: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
		ibUser: 'DevUser',
		ibPassword: 'MySecretPassword',
		xmlDir: 'D:\\work\\xml',
		filesListPath: 'C:\\Temp\\files.txt',
		updateDbCfg: true,
		outLogPath: 'C:\\Temp\\out.log',
	});

	assert.deepEqual(cfgArgs, [
		'DESIGNER',
		'/S',
		'127.0.0.1\\DEMOAI27',
		'/N',
		'DevUser',
		'/P',
		'MySecretPassword',
		'/DisableStartupDialogs',
		'/DisableStartupMessages',
		'/LoadConfigFromFiles',
		'D:\\work\\xml',
		'-files',
		'C:\\Temp\\files.txt',
		'-updateConfigDumpInfo',
		'/UpdateDBCfg',
		'/Out',
		'C:\\Temp\\out.log',
	]);

	const maskedCfg = maskDesignerArgsForLog(cfgArgs, ['MySecretPassword']);
	assert.equal(maskedCfg[maskedCfg.indexOf('/P') + 1], '***');
	assert.ok(!maskedCfg.includes('MySecretPassword'));

	const extArgs = buildIncrementalLoadDesignerArgs({
		connectionString: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
		xmlDir: 'D:\\work\\xml-ext',
		filesListPath: 'C:\\Temp\\ext-files.txt',
		extensionName: 'ОсновноеРасширение',
		updateDbCfg: true,
	});

	assert.deepEqual(extArgs, [
		'DESIGNER',
		'/S',
		'127.0.0.1\\DEMOAI27',
		'/DisableStartupDialogs',
		'/DisableStartupMessages',
		'/LoadConfigFromFiles',
		'D:\\work\\xml-ext',
		'-files',
		'C:\\Temp\\ext-files.txt',
		'-updateConfigDumpInfo',
		'-Extension',
		'ОсновноеРасширение',
		'/UpdateDBCfg',
		'-Extension',
		'ОсновноеРасширение',
	]);
});
