import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRdbgApiCapabilities, normalizeTargetType } from '../../features/debug/native/rdbg/rdbgTypes';
import {
	decodeAttachDebugUIResponse,
	decodeBase64Utf8,
	decodeDetachDebugUIResponse,
	decodeErrorXml,
	decodeEvalExprBatchResponse,
	decodeGetDbgTargetsResponse,
	decodePingResponse,
	encodeAttachDebugUIRequest,
	encodeBase64Utf8,
	encodeEvalExprBatchRequest,
	encodeGetDbgTargetsRequest,
	encodeInitSettingsRequest,
	encodeSetBreakOnNextStatementRequest,
	encodeSetBreakpointsRequest,
} from '../../features/debug/native/rdbg/rdbgXmlCodec';

test('parseRdbgApiCapabilities: корректное числовое сравнение версий 8.3.9 vs 8.3.27', () => {
	const v9 = parseRdbgApiCapabilities('8.3.9.2000');
	assert.equal(v9.supportsPresOptions, false);
	assert.equal(v9.supportsExtensions, false);
	assert.equal(v9.supportsCollectionPaging, false);

	const v10 = parseRdbgApiCapabilities('8.3.10');
	assert.equal(v10.supportsPresOptions, true);
	assert.equal(v10.supportsExtensions, true);
	assert.equal(v10.supportsStructuredRteStack, false);

	const v21 = parseRdbgApiCapabilities('8.3.21');
	assert.equal(v21.supportsCollectionPaging, true);
	assert.equal(v21.supportsExtendedBreakpoints, false);

	const v24 = parseRdbgApiCapabilities('8.3.24');
	assert.equal(v24.supportsExtendedBreakpoints, true);
	assert.equal(v24.supportsWebSocketTargets, false);

	const v27 = parseRdbgApiCapabilities('8.3.27.1500');
	assert.equal(v27.supportsWebSocketTargets, true);
});

test('normalizeTargetType: корректно приводим псевдонимы launch.json к wire-формату 1С', () => {
	assert.equal(normalizeTargetType('WebClient'), 'WEBClient');
	assert.equal(normalizeTargetType('ComConnector'), 'COMConnector');
	assert.equal(normalizeTargetType('WebService'), 'WEBService');
	assert.equal(normalizeTargetType('HttpService'), 'HTTPService');
	assert.equal(normalizeTargetType('Job'), 'JOB');
	assert.equal(normalizeTargetType('WebSocket'), 'WebSocket');
	assert.equal(normalizeTargetType('WebSocketFileMode'), 'WebSocketFileMode');
	assert.equal(normalizeTargetType('ManagedClient'), 'ManagedClient');
	assert.equal(normalizeTargetType('Server'), 'Server');
});

test('XML-кодер: BOM, Base64, точные опечатки 1С (degugAreaName, inacessibleModuleID, RDBGSetBreamOnNextStatementRequest)', () => {
	const caps27 = parseRdbgApiCapabilities('8.3.27');

	const attachXml = encodeAttachDebugUIRequest('DEMOAI27', 'ui-1', 'Администратор', 'секрет');
	assert.equal(attachXml.charCodeAt(0), 0xfeff);
	assert.ok(attachXml.includes(`<userName>${encodeBase64Utf8('Администратор')}</userName>`));
	assert.ok(attachXml.includes(`<credentials>${encodeBase64Utf8('секрет')}</credentials>`));
	assert.ok(attachXml.includes('xsi:type="rdbg:RDBGAttachDebugUIRequest"'));

	const targetsXml = encodeGetDbgTargetsRequest('DEMOAI27', 'ui-1', 'Область1');
	assert.ok(targetsXml.includes('<degugAreaName>Область1</degugAreaName>'));

	const pauseXml = encodeSetBreakOnNextStatementRequest('DEMOAI27', 'ui-1');
	assert.ok(pauseXml.includes('xsi:type="rdbg:RDBGSetBreamOnNextStatementRequest"'));

	const initXml = encodeInitSettingsRequest(
		'DEMOAI27',
		'ui-1',
		{
			bpWorkspace: [
				{
					id: {
						type: 'ConfigModule',
						objectID: '11111111-1111-1111-1111-111111111111',
						propertyID: 'd5963243-262e-4398-b4d7-fb16d06484f6',
					},
					bpInfo: [
						{
							line: 42,
							isActive: true,
							breakOnHitCount: true,
							hitCount: 5,
							hitCountVariant: 2,
							showOutputMessage: true,
							putExpressionResult: '"x=" + (x)',
							continueExecution: true,
						},
					],
				},
			],
			rteProcessing: {
				stopOnErrors: true,
				analyzeErrorStr: true,
				items: [
					{ include: true, str: 'Деление на ноль' },
					{ include: false, str: 'Тест' },
				],
			},
			inaccessibleModuleIDs: [
				{
					type: 'ConfigModule',
					objectID: '22222222-2222-2222-2222-222222222222',
					propertyID: 'd5963243-262e-4398-b4d7-fb16d06484f6',
				},
			],
			autoAttachSettings: { targetTypes: ['ManagedClient', 'Server'], areaNames: ['Область1'] },
		},
		caps27
	);
	assert.ok(initXml.includes('<bpWorkspace><bp:moduleBPInfo>'));
	assert.ok(initXml.includes('<bp:hitCountVariant>2</bp:hitCountVariant>'));
	assert.ok(initXml.includes('<bp:continueExecution>true</bp:continueExecution>'));
	assert.ok(initXml.includes('<inacessibleModuleID>'));
	assert.ok(initXml.includes('<rte:include>false</rte:include>'));
	assert.ok(initXml.includes('<aa:targetType>ManagedClient</aa:targetType>'));

	const bpLegacyXml = encodeSetBreakpointsRequest(
		'DEMOAI27',
		'ui-1',
		[
			{
				id: {
					type: 'ExtensionModule',
					extensionName: 'ОсновноеРасширение',
					objectID: '33333333-3333-3333-3333-333333333333',
					propertyID: 'a637f77f-3840-441d-a1c3-699c8c5cb7e0',
				},
				bpInfo: [{ line: 10, isActive: true, condition: 'А > 0' }],
			},
		],
		parseRdbgApiCapabilities('8.3.20')
	);
	assert.ok(bpLegacyXml.includes('<base:extensionName>ОсновноеРасширение</base:extensionName>'));
	assert.ok(!bpLegacyXml.includes('<bp:hitCountVariant>'));
});

test('XML-кодер: evalExpr поддерживает presOptions (>=8.3.10), startIndex/pageSize (>=8.3.21) и батчинг', () => {
	const batchXml = encodeEvalExprBatchRequest(
		'DEMOAI27',
		'ui-1',
		'target-1',
		[
			{
				expressionID: 'e1',
				expressionResultID: 'r1',
				stackLevel: 0,
				path: [{ itemType: 'expression', expression: 'ТЗ' }],
				interfaces: ['collection'],
				maxTextSize: 512,
				stopOnFirstEOL: false,
				startIndex: 0,
				pageSize: 50,
			},
			{
				expressionID: 'e2',
				expressionResultID: 'r2',
				stackLevel: 0,
				path: [{ itemType: 'expression', expression: 'А' }],
				interfaces: ['context'],
				maxTextSize: 0,
			},
		],
		300,
		parseRdbgApiCapabilities('8.3.27')
	);
	assert.ok(batchXml.includes('<calcWaitingTime>300</calcWaitingTime>'));
	assert.ok(batchXml.includes('<calc:startIndex>0</calc:startIndex><calc:pageSize>50</calc:pageSize>'));
	assert.ok(batchXml.includes('<calc:presOptions><calc:maxTextSize>512</calc:maxTextSize>'));
	assert.equal((batchXml.match(/<expr>/g) ?? []).length, 2);

	const oldXml = encodeEvalExprBatchRequest(
		'DEMOAI27',
		'ui-1',
		'target-1',
		[
			{
				expressionID: 'e1',
				expressionResultID: 'r1',
				stackLevel: 0,
				path: [{ itemType: 'expression', expression: 'ТЗ' }],
				interfaces: ['collection'],
				maxTextSize: 256,
				startIndex: 0,
				pageSize: 50,
			},
		],
		100,
		parseRdbgApiCapabilities('8.3.9')
	);
	assert.ok(!oldXml.includes('<calc:presOptions>'));
	assert.ok(oldXml.includes('<calc:maxTextSize>256</calc:maxTextSize>'));
	assert.ok(!oldXml.includes('<calc:startIndex>'));
});

test('XML-декодер: Base64 UTF-8, inline колонки таблицы, ping-команды и <exception>', () => {
	const presB64 = encodeBase64Utf8('ТаблицаЗначений (2)');
	const colValB64 = encodeBase64Utf8('Номенклатура 1');
	const evalRespXml = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>
<response xmlns="http://v8.1c.ru/8.3/debugger/debugBaseData">
  <result>
    <expressionResultID>res-1</expressionResultID>
    <errorOccurred>false</errorOccurred>
    <resultValueInfo>
      <typeName>ТаблицаЗначений</typeName>
      <pres>${presB64}</pres>
      <isIIndexedCollectionRO>true</isIIndexedCollectionRO>
      <collectionSize>250</collectionSize>
    </resultValueInfo>
    <calculationResult>
      <valueOfCollectionInfo>
        <index>0</index>
        <valueInfo>
          <typeName>СтрокаТаблицыЗначений</typeName>
          <isSupportIContext>true</isSupportIContext>
          <pres>${encodeBase64Utf8('Строка')}</pres>
        </valueInfo>
        <valueOfContextPropInfo>
          <propInfo><propName>Товар</propName><isWritable>true</isWritable></propInfo>
          <valueInfo><typeName>Строка</typeName><pres>${colValB64}</pres></valueInfo>
        </valueOfContextPropInfo>
      </valueOfCollectionInfo>
    </calculationResult>
  </result>
</response>`;

	const decoded = decodeEvalExprBatchResponse(evalRespXml);
	assert.equal(decoded.length, 1);
	assert.equal(decoded[0].resultValueInfo?.presentation, 'ТаблицаЗначений (2)');
	assert.equal(decoded[0].resultValueInfo?.collectionSize, 250);
	assert.equal(decoded[0].collectionItems.length, 1);
	assert.equal(decoded[0].collectionItems[0].contextProperties?.[0]?.name, 'Товар');
	assert.equal(decoded[0].collectionItems[0].contextProperties?.[0]?.valueInfo.presentation, 'Номенклатура 1');

	const pingXml = `<response>
  <result>
    <cmdID>callStackFormed</cmdID>
    <targetID><id>t-1</id><seanceId>s-1</seanceId><seanceNo>7</seanceNo><targetType>ManagedClient</targetType><userName>Иванов</userName></targetID>
    <stopByBP>true</stopByBP>
    <hasMessage>true</hasMessage>
    <message>Привет из logpoint</message>
    <sendMessageOnly>true</sendMessageOnly>
    <callStack>
      <moduleID><type>ConfigModule</type><objectID>11111111-1111-1111-1111-111111111111</objectID><propertyID>d5963243-262e-4398-b4d7-fb16d06484f6</propertyID></moduleID>
      <lineNo>15</lineNo>
      <presentation>${encodeBase64Utf8('ОбщийМодуль.Тест.Модуль : 15')}</presentation>
    </callStack>
  </result>
</response>`;
	const cmds = decodePingResponse(pingXml);
	assert.equal(cmds.length, 1);
	assert.equal(cmds[0].cmdID, 'callStackFormed');
	if (cmds[0].cmdID === 'callStackFormed') {
		assert.equal(cmds[0].sendMessageOnly, true);
		assert.equal(cmds[0].message, 'Привет из logpoint');
		assert.equal(cmds[0].callStack[0].presentation, 'ОбщийМодуль.Тест.Модуль : 15');
	}

	assert.equal(
		decodeErrorXml('<exception xmlns="http://v8.1c.ru/8.2/virtual-resource-system"><descr>База занята</descr></exception>', 'fallback'),
		'База занята'
	);
	assert.equal(decodeBase64Utf8(encodeBase64Utf8('Тест кириллицы')), 'Тест кириллицы');

	assert.equal(decodeAttachDebugUIResponse('<response><result>registered</result></response>'), 'registered');
	assert.equal(decodeAttachDebugUIResponse('<response><result>credentialsRequired</result></response>'), 'credentialsRequired');
	assert.equal(decodeDetachDebugUIResponse('<response><result>true</result></response>'), true);
	const targets = decodeGetDbgTargetsResponse(
		'<response><id><id>t-1</id><seanceId>s-1</seanceId><seanceNo>1</seanceNo><targetType>ManagedClient</targetType><userName>Админ</userName></id></response>'
	);
	assert.equal(targets.length, 1);
	assert.equal(targets[0].id, 't-1');
	assert.equal(targets[0].targetType, 'ManagedClient');
});
