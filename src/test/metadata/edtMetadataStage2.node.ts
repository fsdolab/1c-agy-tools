/**
 * Node-тесты Этапа 2: инициализация `.mdo` по EDT-спецификации и поиск недостающих CFE-заимствований.
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

const nodeRequire = createRequire(__filename);
const NodeModule = nodeRequire('node:module') as {
	_load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalLoad = NodeModule._load;
NodeModule._load = function patchedLoad(request: string, parent: unknown, isMain: boolean): unknown {
	if (request === 'vscode') {
		return {
			Uri: { file: (fsPath: string) => ({ fsPath, scheme: 'file' }) },
			window: { createOutputChannel: () => ({ appendLine: () => undefined }) },
		};
	}
	return originalLoad.call(this, request, parent, isMain);
};

const { createEdtObject } = require('../../features/metadata/edtRegisterBuilder') as typeof import('../../features/metadata/edtRegisterBuilder');
const { extractAdoptedDependencies, findMissingAdoptedReferences } = require('../../features/metadata/edtObjectBelonging') as typeof import('../../features/metadata/edtObjectBelonging');

test('createEdtObject: заполняет дефолтные свойства Catalog и AccumulationRegister по EDT Initializer', async () => {
	const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'edt-stage2-'));
	try {
		const srcDir = path.join(tmp, 'src');
		const cfgDir = path.join(srcDir, 'Configuration');
		await fs.mkdir(cfgDir, { recursive: true });
		const cfgPath = path.join(cfgDir, 'Configuration.mdo');
		await fs.writeFile(
			cfgPath,
			'<?xml version="1.0" encoding="UTF-8"?>\n<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass">\n  <namePrefix>кдм</namePrefix>\n</mdclass:Configuration>\n',
			'utf8'
		);

		const catalogPath = await createEdtObject(cfgPath, 'CATALOG', 'кдмТестСправочник');
		const catalogXml = await fs.readFile(catalogPath, 'utf8');
		assert.ok(catalogXml.includes('<levelCount>2</levelCount>'));
		assert.ok(catalogXml.includes('<codeType>String</codeType>'));
		assert.ok(catalogXml.includes('<checkUnique>true</checkUnique>'));
		assert.ok(catalogXml.includes('<dataLockControlMode>Managed</dataLockControlMode>'));

		const regPath = await createEdtObject(cfgPath, 'ACCUMULATION_REGISTER', 'кдмТестРегистр');
		const regXml = await fs.readFile(regPath, 'utf8');
		assert.ok(regXml.includes('<registerType>Balance</registerType>'));
		assert.ok(regXml.includes('<enableTotalsSplitting>true</enableTotalsSplitting>'));
		assert.ok(regXml.includes('<fullTextSearch>DontUse</fullTextSearch>'));

		const updatedCfg = await fs.readFile(cfgPath, 'utf8');
		assert.ok(updatedCfg.includes('<catalogs>Catalog.кдмТестСправочник</catalogs>'));
		assert.ok(updatedCfg.includes('<accumulationRegisters>AccumulationRegister.кдмТестРегистр</accumulationRegisters>'));
	} finally {
		await fs.rm(tmp, { recursive: true, force: true });
	}
});

test('objectBelonging: находит недостающие заимствования для CFE Configuration.mdo', () => {
	const eventSubXml = `
		<mdclass:EventSubscription>
			<name>кдмПередЗаписьюЗаказа</name>
			<source>
				<types>DocumentObject.Заказ</types>
				<types>CatalogRef.Контрагенты</types>
			</source>
			<attributes>
				<type>
					<types>DefinedType.ДенежнаяСумма</types>
				</type>
			</attributes>
		</mdclass:EventSubscription>
	`;
	const cfgMdoXml = `
		<mdclass:Configuration>
			<catalogs>Catalog.Контрагенты</catalogs>
		</mdclass:Configuration>
	`;

	assert.deepEqual(extractAdoptedDependencies(eventSubXml), [
		'Catalog.Контрагенты',
		'DefinedType.ДенежнаяСумма',
		'Document.Заказ',
	]);
	assert.deepEqual(findMissingAdoptedReferences(eventSubXml, cfgMdoXml), [
		'DefinedType.ДенежнаяСумма',
		'Document.Заказ',
	]);
});
