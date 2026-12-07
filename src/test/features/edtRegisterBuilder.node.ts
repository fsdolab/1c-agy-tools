import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';

import {
	createEdtObject,
	createEdtRegister,
	isEdtObjectKind,
	isEdtRegisterKind,
	suggestEdtObjectName,
	suggestEdtRegisterName,
	type EdtObjectKind,
	type EdtRegisterKind,
} from '../../features/metadata/edtRegisterBuilder';

test('edtRegisterBuilder: создаёт 4 типа регистров с namePrefix и обновляет Configuration.mdo', async () => {
	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'edt-reg-test-'));
	try {
		const cfgDir = path.join(tmpDir, 'src', 'Configuration');
		await fs.mkdir(cfgDir, { recursive: true });
		const cfgMdo = path.join(cfgDir, 'Configuration.mdo');
		await fs.writeFile(
			cfgMdo,
			[
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-111111111111">',
				'  <name>ТестРасш</name>',
				'  <namePrefix>аги_</namePrefix>',
				'</mdclass:Configuration>',
				'',
			].join('\n'),
			'utf8'
		);

		const cases: Array<{ kind: EdtRegisterKind; subdir: string; tag: string; mdType: string }> = [
			{
				kind: 'INFORMATION_REGISTER',
				subdir: 'InformationRegisters',
				tag: 'informationRegisters',
				mdType: 'InformationRegister',
			},
			{
				kind: 'ACCUMULATION_REGISTER',
				subdir: 'AccumulationRegisters',
				tag: 'accumulationRegisters',
				mdType: 'AccumulationRegister',
			},
			{
				kind: 'ACCOUNTING_REGISTER',
				subdir: 'AccountingRegisters',
				tag: 'accountingRegisters',
				mdType: 'AccountingRegister',
			},
			{
				kind: 'CALCULATION_REGISTER',
				subdir: 'CalculationRegisters',
				tag: 'calculationRegisters',
				mdType: 'CalculationRegister',
			},
		];

		for (const c of cases) {
			assert.equal(isEdtRegisterKind(c.kind), true);
			const suggested = await suggestEdtRegisterName(cfgMdo, c.kind);
			assert.ok(suggested.startsWith('аги_'), `Ожидался префикс аги_, получено: ${suggested}`);

			const createdPath = await createEdtRegister(cfgMdo, c.kind, suggested);
			assert.equal(
				createdPath,
				path.join(tmpDir, 'src', c.subdir, suggested, `${suggested}.mdo`)
			);

			const mdoText = await fs.readFile(createdPath, 'utf8');
			assert.ok(mdoText.includes(`<mdclass:${c.mdType}`));
			assert.ok(mdoText.includes(`<name>${suggested}</name>`));

			const cfgText = await fs.readFile(cfgMdo, 'utf8');
			assert.ok(cfgText.includes(`<${c.tag}>${c.mdType}.${suggested}</${c.tag}>`));
		}

		const extraCases: Array<{ kind: EdtObjectKind; subdir: string; tag: string; mdType: string; hasModule?: boolean; extraFiles?: string[] }> = [
			{ kind: 'CATALOG', subdir: 'Catalogs', tag: 'catalogs', mdType: 'Catalog' },
			{ kind: 'DOCUMENT', subdir: 'Documents', tag: 'documents', mdType: 'Document' },
			{ kind: 'COMMON_MODULE', subdir: 'CommonModules', tag: 'commonModules', mdType: 'CommonModule', hasModule: true },
			{ kind: 'HTTP_SERVICE', subdir: 'HTTPServices', tag: 'httpServices', mdType: 'HTTPService', hasModule: true },
			{ kind: 'BOT', subdir: 'Bots', tag: 'bots', mdType: 'Bot', hasModule: true },
			{ kind: 'BUSINESS_PROCESS', subdir: 'BusinessProcesses', tag: 'businessProcesses', mdType: 'BusinessProcess' },
			{ kind: 'COMMON_FORM', subdir: 'CommonForms', tag: 'commonForms', mdType: 'CommonForm', extraFiles: ['Form.form', 'Module.bsl'] },
			{ kind: 'COMMON_TEMPLATE', subdir: 'CommonTemplates', tag: 'commonTemplates', mdType: 'CommonTemplate', extraFiles: ['Template.txt'] },
		];

		for (const c of extraCases) {
			assert.equal(isEdtObjectKind(c.kind), true);
			const suggested = await suggestEdtObjectName(cfgMdo, c.kind);
			const createdPath = await createEdtObject(cfgMdo, c.kind, suggested);
			assert.equal(
				createdPath,
				path.join(tmpDir, 'src', c.subdir, suggested, `${suggested}.mdo`)
			);
			const cfgText = await fs.readFile(cfgMdo, 'utf8');
			assert.ok(cfgText.includes(`<${c.tag}>${c.mdType}.${suggested}</${c.tag}>`));
			if (c.hasModule) {
				await fs.access(path.join(tmpDir, 'src', c.subdir, suggested, 'Module.bsl'));
			}
			for (const ef of c.extraFiles ?? []) {
				await fs.access(path.join(tmpDir, 'src', c.subdir, suggested, ef));
			}
		}
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true });
	}
});
