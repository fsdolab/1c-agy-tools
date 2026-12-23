import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	OnecDebugSessionCore,
	type DapProtocolMessage,
} from '../../features/debug/native/core/onecDebugSessionCore';
import {
	launchOnecClient,
	parseDebugConnection,
	type LaunchedClientExitInfo,
	type LaunchedClientHandle,
} from '../../features/debug/native/runtime/processOrchestrator';
import { encodeBase64Utf8 } from '../../features/debug/native/rdbg/rdbgXmlCodec';
import { MODULE_PROPERTY_IDS } from '../../features/debug/native/metadata/modulePropertyIds';

interface MockRequestRecord {
	url: string;
	body: string;
}

class MockRdbgServer {
	readonly requests: MockRequestRecord[] = [];
	readonly pingQueue: string[] = [];
	targetsXml = '<response/>';
	server?: http.Server;
	port = 0;

	async start(): Promise<void> {
		this.server = http.createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on('data', (c: Buffer) => chunks.push(c));
			req.on('end', () => {
				const body = Buffer.concat(chunks).toString('utf8');
				const url = req.url ?? '';
				this.requests.push({ url, body });

				res.setHeader('Content-Type', 'application/xml');
				if (url.includes('cmd=test')) {
					res.writeHead(200);
					res.end('');
					return;
				}
				if (url.includes('cmd=getRDbgAPIVer')) {
					res.writeHead(200);
					res.end('<response><version>8.3.27</version></response>');
					return;
				}
				if (url.includes('cmd=attachDebugUI')) {
					res.writeHead(200);
					res.end('<response><result>registered</result></response>');
					return;
				}
				if (url.includes('cmd=getDbgTargets')) {
					res.writeHead(200);
					res.end(this.targetsXml);
					return;
				}
				if (url.includes('cmd=pingDebugUIParams')) {
					if (this.pingQueue.length > 0) {
						res.writeHead(200);
						res.end(this.pingQueue.shift());
					} else {
						res.writeHead(204);
						res.end('');
					}
					return;
				}
				if (url.includes('cmd=getCallStack')) {
					res.writeHead(200);
					res.end(`<response>
  <callStack>
    <moduleID><type>ConfigModule</type><objectID>10000000-0000-0000-0000-000000000001</objectID><propertyID>${MODULE_PROPERTY_IDS.managedApplicationModule}</propertyID></moduleID>
    <lineNo>3</lineNo>
    <presentation>${encodeBase64Utf8('МодульУправляемогоПриложения : 3')}</presentation>
  </callStack>
</response>`);
					return;
				}
				if (url.includes('cmd=evalLocalVariables')) {
					res.writeHead(200);
					res.end(`<response>
  <result>
    <errorOccurred>false</errorOccurred>
    <calculationResult>
      <valueOfContextPropInfo>
        <propInfo><propName>Сумма</propName><isWritable>true</isWritable></propInfo>
        <valueInfo><typeName>Число</typeName><pres>${encodeBase64Utf8('100')}</pres></valueInfo>
      </valueOfContextPropInfo>
    </calculationResult>
  </result>
</response>`);
					return;
				}
				if (url.includes('cmd=evalExpr')) {
					const matches = [...body.matchAll(/<calc:expressionResultID>([^<]+)<\/calc:expressionResultID>/g)];
					const exprMatches = [...body.matchAll(/<calc:expression>([^<]*)<\/calc:expression>/g)];
					const resultsXml = matches
						.map((m, idx) => {
							const resId = m[1];
							const expr = exprMatches[idx]?.[1] ?? '';
							if (expr === 'ТЗ') {
								return `<result>
  <expressionResultID>${resId}</expressionResultID>
  <errorOccurred>false</errorOccurred>
  <resultValueInfo>
    <typeName>ТаблицаЗначений</typeName>
    <pres>${encodeBase64Utf8('ТаблицаЗначений (200)')}</pres>
    <isIIndexedCollectionRO>true</isIIndexedCollectionRO>
    <collectionSize>200</collectionSize>
  </resultValueInfo>
  <calculationResult>
    <valueOfCollectionInfo>
      <index>0</index>
      <valueInfo><typeName>СтрокаТаблицыЗначений</typeName><isSupportIContext>true</isSupportIContext><pres>${encodeBase64Utf8('Строка 0')}</pres></valueInfo>
      <valueOfContextPropInfo>
        <propInfo><propName>Товар</propName><isWritable>true</isWritable></propInfo>
        <valueInfo><typeName>Строка</typeName><pres>${encodeBase64Utf8('Карандаш')}</pres></valueInfo>
      </valueOfContextPropInfo>
    </valueOfCollectionInfo>
  </calculationResult>
</result>`;
							}
							return `<result>
  <expressionResultID>${resId}</expressionResultID>
  <errorOccurred>false</errorOccurred>
  <resultValueInfo>
    <typeName>Строка</typeName>
    <pres>${encodeBase64Utf8(`val:${expr}`)}</pres>
  </resultValueInfo>
</result>`;
						})
						.join('');
					res.writeHead(200);
					res.end(`<response>${resultsXml}</response>`);
					return;
				}
				if (url.includes('cmd=modifyValue')) {
					res.writeHead(200);
					res.end(`<response><processed>true</processed><newValueState><typeName>Число</typeName><pres>${encodeBase64Utf8('250')}</pres></newValueState></response>`);
					return;
				}
				if (url.includes('cmd=step')) {
					res.writeHead(200);
					res.end('<response/>');
					return;
				}
				res.writeHead(204);
				res.end('');
			});
		});

		await new Promise<void>((resolve) => {
			this.server!.listen(0, '127.0.0.1', () => {
				const addr = this.server!.address();
				this.port = typeof addr === 'object' && addr ? addr.port : 0;
				resolve();
			});
		});
	}

	async stop(): Promise<void> {
		await new Promise<void>((resolve) => this.server?.close(() => resolve()) ?? resolve());
	}
}

class DapDriver {
	readonly messages: DapProtocolMessage[] = [];
	private seq = 1;
	private waiters: Array<{ predicate: (m: DapProtocolMessage) => boolean; resolve: (m: DapProtocolMessage) => void }> = [];

	readonly core: OnecDebugSessionCore;

	constructor(extraOptions: Partial<ConstructorParameters<typeof OnecDebugSessionCore>[0]> = {}) {
		this.core = new OnecDebugSessionCore({
			send: (msg) => {
				this.messages.push(msg);
				for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
					if (this.waiters[i].predicate(msg)) {
						const w = this.waiters.splice(i, 1)[0];
						w.resolve(msg);
					}
				}
			},
			...extraOptions,
		});
	}

	request(command: string, args: Record<string, unknown> = {}): Promise<DapProtocolMessage> {
		const reqSeq = this.seq;
		this.seq += 1;
		const promise = this.waitFor((m) => m.type === 'response' && m.request_seq === reqSeq, `response:${command}`);
		this.core.handleMessage({ seq: reqSeq, type: 'request', command, arguments: args });
		return promise;
	}

	waitFor(predicate: (m: DapProtocolMessage) => boolean, label = 'DAP message', timeoutMs = 4000): Promise<DapProtocolMessage> {
		const found = this.messages.find(predicate);
		if (found) {
			return Promise.resolve(found);
		}
		return new Promise<DapProtocolMessage>((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(
					new Error(
						`Timed out waiting for ${label} after ${timeoutMs}ms; seen=${JSON.stringify(
							this.messages.map((m) => (m.type === 'event' ? `ev:${m.event}` : `${m.type}:${m.command}:${m.success}`))
						)}`
					)
				);
			}, timeoutMs);
			this.waiters.push({
				predicate,
				resolve: (m) => {
					clearTimeout(timer);
					resolve(m);
				},
			});
		});
	}
}

test('OnecDebugSessionCore: атомарный initSettings ДО запуска 1cv8c, все фиксы донора и микро-батчинг', async () => {
	const mock = new MockRdbgServer();
	await mock.start();
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '1c-agy-native-dap-'));
	const eventsOrder: string[] = [];

	try {
		const cfgSrc = path.join(tmp, 'src');
		fs.mkdirSync(path.join(cfgSrc, 'Configuration'), { recursive: true });
		fs.writeFileSync(
			path.join(cfgSrc, 'Configuration', 'Configuration.mdo'),
			'<mdclass:Configuration uuid="10000000-0000-0000-0000-000000000001"><name>Demo</name></mdclass:Configuration>'
		);
		const appMod = path.join(cfgSrc, 'Configuration', 'ManagedApplicationModule.bsl');
		fs.writeFileSync(appMod, 'Процедура ПриНачале()\n\t// comment\n\tА = 1;\nКонецПроцедуры\n');

		const driver = new DapDriver({
			platformBinOverride: tmp,
			launchClientOverride: () => {
				eventsOrder.push('clientSpawned');
			},
		});

		try {
			const initResp = await driver.request('initialize', {});
			assert.equal(initResp.success, true);

			const launchResp = await driver.request('launch', {
				rootProject: tmp,
				connectionString: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
				debugServerHost: '127.0.0.1',
				debugServerPort: mock.port,
				autoAttachTypes: ['ManagedClient', 'Server'],
				debugPollMinDelayMs: 10,
				debugPollMaxDelayMs: 50,
				calcWaitingTimeMs: 300,
			});
			assert.equal(launchResp.success, true);
			await driver.waitFor((m) => m.type === 'event' && m.event === 'initialized', 'ev:initialized');

			// Set breakpoints BEFORE configurationDone -> zero HTTP yet, coalesced!
			const bpResp = await driver.request('setBreakpoints', {
				source: { path: appMod },
				breakpoints: [{ line: 2, hitCondition: '>=3' }],
			});
			assert.equal(bpResp.success, true);
			const bpBody = bpResp.body as { breakpoints: Array<{ verified: boolean; line: number }> };
			assert.equal(bpBody.breakpoints[0].verified, true);
			assert.equal(bpBody.breakpoints[0].line, 3);
			assert.equal(mock.requests.some((r) => r.url.includes('cmd=setBreakpoints')), false);

			// configurationDone -> sends ONE atomic initSettings BEFORE spawning 1cv8c!
			await driver.request('configurationDone', {});
			const initReq = mock.requests.find((r) => r.url.includes('cmd=initSettings'));
			assert.ok(initReq, 'initSettings must be sent on configurationDone');
			assert.ok(initReq.body.includes('<bp:line>3</bp:line>'));
			assert.ok(initReq.body.includes('<bp:hitCountVariant>2</bp:hitCountVariant>'));
			assert.deepEqual(eventsOrder, ['clientSpawned']);

			// 1. Test targetStarted -> targetQuit -> targetStarted (NO threadId collision bug!)
			mock.pingQueue.push(`<response>
  <result><cmdID>targetStarted</cmdID><targetID><id>client-1</id><seanceId>seance-A</seanceId><seanceNo>1</seanceNo><targetType>ManagedClient</targetType><userName>Админ</userName></targetID></result>
  <result><cmdID>targetQuit</cmdID><targetID><id>client-1</id><seanceId>seance-A</seanceId><seanceNo>1</seanceNo><targetType>ManagedClient</targetType><userName>Админ</userName></targetID></result>
  <result><cmdID>targetStarted</cmdID><targetID><id>client-2</id><seanceId>seance-A</seanceId><seanceNo>2</seanceNo><targetType>ManagedClient</targetType><userName>Админ</userName></targetID></result>
  <result><cmdID>targetStarted</cmdID><targetID><id>server-2</id><seanceId>seance-A</seanceId><seanceNo>2</seanceNo><targetType>Server</targetType><userName>Админ</userName></targetID></result>
</response>`);
			await driver.waitFor((m) => m.type === 'event' && m.event === 'thread' && (m.body as { reason?: string }).reason === 'exited', 'ev:thread:exited');
			await driver.waitFor((m) => m.type === 'event' && m.event === 'thread' && (m.body as { threadId?: number }).threadId === 3, 'ev:thread:3');

			// Wait until server-2 is attached
			const threadsResp = await driver.request('threads');
			const threads = (threadsResp.body as { threads: Array<{ id: number; name: string }> }).threads;
			assert.equal(threads.length, 2);
			const serverThread = threads.find((t) => t.name.includes('Сервер'))!;
			assert.ok(serverThread);

			// 2. Test rteProcessing -> MUST clear `resumed` so variables work! + client-server stack merge!
			mock.pingQueue.push(`<response>
  <result>
    <cmdID>rteProcessing</cmdID>
    <targetID><id>server-2</id><seanceId>seance-A</seanceId><seanceNo>2</seanceNo><targetType>Server</targetType><userName>Админ</userName></targetID>
    <exception><descr>Деление на ноль</descr></exception>
    <callStack>
      <moduleID><type>ConfigModule</type><objectID>10000000-0000-0000-0000-000000000001</objectID><propertyID>${MODULE_PROPERTY_IDS.managedApplicationModule}</propertyID></moduleID>
      <lineNo>3</lineNo>
      <presentation>${encodeBase64Utf8('СервернаяПроцедура : 3')}</presentation>
    </callStack>
  </result>
</response>`);
			const stoppedMsg = await driver.waitFor((m) => m.type === 'event' && m.event === 'stopped', 'ev:stopped');
			assert.equal((stoppedMsg.body as { reason: string }).reason, 'exception');

			const stackResp = await driver.request('stackTrace', { threadId: serverThread.id });
			const frames = (stackResp.body as { stackFrames: Array<{ id: number; name: string }> }).stackFrames;
			assert.equal(frames.length, 2);
			assert.ok(frames[1].name.startsWith('[Клиент]'));

			const scopesResp = await driver.request('scopes', { frameId: frames[0].id });
			const scopeRef = (scopesResp.body as { scopes: Array<{ variablesReference: number }> }).scopes[0].variablesReference;
			const varsResp = await driver.request('variables', { variablesReference: scopeRef });
			const vars = (varsResp.body as { variables: Array<{ name: string; value: string }> }).variables;
			assert.equal(vars.length, 1);
			assert.equal(vars[0].name, 'Сумма');
			assert.equal(vars[0].value, '100');

			// 3. Test zero-HTTP cached snapshot fast-path!
			const evalCountBefore = mock.requests.filter((r) => r.url.includes('cmd=evalLocalVariables')).length;
			const snap = await driver.core.captureCachedSnapshot(serverThread.id);
			assert.ok(snap);
			assert.equal(snap.frames.length, 2);
			assert.equal(snap.variables[0].name, 'Сумма');
			assert.equal(
				mock.requests.filter((r) => r.url.includes('cmd=evalLocalVariables')).length,
				evalCountBefore,
				'captureCachedSnapshot must reuse cache with 0 extra HTTP requests!'
			);

			// 4. Test micro-batched evaluate (4 parallel evaluates -> 1 HTTP evalExpr!)
			const evalHttpBefore = mock.requests.filter((r) => r.url.includes('cmd=evalExpr')).length;
			const [e1, e2, e3, tz] = await Promise.all([
				driver.request('evaluate', { expression: 'А1', frameId: frames[0].id, context: 'watch' }),
				driver.request('evaluate', { expression: 'А2', frameId: frames[0].id, context: 'watch' }),
				driver.request('evaluate', { expression: 'А3', frameId: frames[0].id, context: 'watch' }),
				driver.request('evaluate', { expression: 'ТЗ', frameId: frames[0].id, context: 'watch' }),
			]);
			assert.equal((e1.body as { result: string }).result, 'val:А1');
			assert.equal((e2.body as { result: string }).result, 'val:А2');
			assert.equal((e3.body as { result: string }).result, 'val:А3');
			assert.equal((tz.body as { indexedVariables?: number }).indexedVariables, 200);
			assert.equal(
				mock.requests.filter((r) => r.url.includes('cmd=evalExpr')).length - evalHttpBefore,
				1,
				'4 simultaneous watch evaluations MUST coalesce into 1 HTTP evalExpr POST!'
			);

			// 5. Test 1-HTTP inline ValueTable row expansion (0 extra HTTP!)
			const tzRef = (tz.body as { variablesReference: number }).variablesReference;
			const evalHttpBeforeRows = mock.requests.filter((r) => r.url.includes('cmd=evalExpr')).length;
			const tzRows = await driver.request('variables', { variablesReference: tzRef, start: 0, count: 50 });
			const row0Ref = (tzRows.body as { variables: Array<{ variablesReference: number }> }).variables[0].variablesReference;
			const row0Cols = await driver.request('variables', { variablesReference: row0Ref });
			assert.equal((row0Cols.body as { variables: Array<{ name: string; value: string }> }).variables[0].name, 'Товар');
			assert.equal((row0Cols.body as { variables: Array<{ name: string; value: string }> }).variables[0].value, 'Карандаш');
			assert.equal(
				mock.requests.filter((r) => r.url.includes('cmd=evalExpr')).length - evalHttpBeforeRows,
				1,
				'expanding row 0 columns must use preloaded inline data with 0 extra HTTP!'
			);

			// 6. Test setVariable (modifyValue)
			const setRes = await driver.request('setVariable', {
				variablesReference: scopeRef,
				name: 'Сумма',
				value: '250',
			});
			assert.equal(setRes.success, true);
			assert.equal((setRes.body as { value: string }).value, '250');

			// 7. Test next/stepIn/stepOut/pause ALL return DAP responses (fixes donor hang!)
			for (const stepCmd of ['next', 'stepIn', 'stepOut', 'pause']) {
				const r = await driver.request(stepCmd, { threadId: serverThread.id });
				assert.equal(r.success, true, `${stepCmd} must send DAP response`);
			}

			// 8. Test custom DAP PascalCase contract
			const targetsReq = await driver.request('DebugTargetsRequest');
			assert.ok(Array.isArray((targetsReq.body as { Items: unknown[] }).Items));

			await driver.request('disconnect', { terminateDebuggee: false });
		} finally {
			driver.core.dispose();
		}
	} finally {
		await mock.stop();
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

function createFakeClientHandle(): LaunchedClientHandle & { emitExit(info: LaunchedClientExitInfo): void } {
	let exitInfo: LaunchedClientExitInfo | undefined;
	let resolveExited!: (info: LaunchedClientExitInfo) => void;
	const exited = new Promise<LaunchedClientExitInfo>((resolve) => {
		resolveExited = resolve;
	});
	const listeners = new Set<(info: LaunchedClientExitInfo) => void>();
	return {
		pid: 42424,
		get hasExited(): boolean {
			return exitInfo !== undefined;
		},
		get exitCode(): number | null {
			return exitInfo?.code ?? null;
		},
		exited,
		onExit(listener: (info: LaunchedClientExitInfo) => void): () => void {
			if (exitInfo) {
				listener(exitInfo);
				return () => undefined;
			}
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		emitExit(info: LaunchedClientExitInfo): void {
			if (exitInfo) {
				return;
			}
			exitInfo = info;
			resolveExited(info);
			for (const l of [...listeners]) {
				l(info);
			}
			listeners.clear();
		},
		dispose(): void {
			listeners.clear();
		},
	};
}

test('OnecDebugSessionCore: выход запущенного клиента 1С автоматически отправляет exited и terminated', async () => {
	const mock = new MockRdbgServer();
	await mock.start();
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '1c-agy-native-exit-'));
	const fakeClient = createFakeClientHandle();

	try {
		const driver = new DapDriver({
			platformBinOverride: tmp,
			launchClientOverride: () => fakeClient,
		});
		try {
			await driver.request('initialize', {});
			const launchResp = await driver.request('launch', {
				rootProject: tmp,
				connectionString: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
				debugServerHost: '127.0.0.1',
				debugServerPort: mock.port,
				autoAttachTypes: ['ManagedClient', 'Server'],
				debugPollMinDelayMs: 10,
				debugPollMaxDelayMs: 50,
			});
			assert.equal(launchResp.success, true);
			await driver.request('configurationDone', {});

			// Simulate user closing the 1C window
			fakeClient.emitExit({ code: 0, signal: null });
			fakeClient.emitExit({ code: 0, signal: null });

			const exitedEv = await driver.waitFor((m) => m.type === 'event' && m.event === 'exited', 'ev:exited');
			assert.equal((exitedEv.body as { exitCode: number }).exitCode, 0);
			await driver.waitFor((m) => m.type === 'event' && m.event === 'terminated', 'ev:terminated');

			await driver.request('disconnect', { terminateDebuggee: true });
			assert.equal(
				driver.messages.filter((m) => m.type === 'event' && m.event === 'terminated').length,
				1,
				'terminated event must be sent exactly once'
			);
			assert.equal(
				mock.requests.some((r) => r.url.includes('cmd=terminateDbgTarget')),
				false,
				'terminateDbgTarget must NOT be called after client has already exited'
			);
			assert.equal(
				mock.requests.some((r) => r.url.includes('cmd=detachDebugUI')),
				true,
				'detachDebugUI must be called on disconnect'
			);
		} finally {
			driver.core.dispose();
		}
	} finally {
		await mock.stop();
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('OnecDebugSessionCore: terminate завершает клиент и сервер своего сеанса, а чужой остановленный поток возобновляется при disconnect', async () => {
	const mock = new MockRdbgServer();
	mock.targetsXml = `<response>
  <id><id>colleague-1</id><seanceId>seance-colleague</seanceId><seanceNo>10</seanceNo><targetType>Server</targetType><userName>Коллега</userName></id>
</response>`;
	await mock.start();
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '1c-agy-native-term-'));
	const fakeClient = createFakeClientHandle();

	try {
		const driver = new DapDriver({
			platformBinOverride: tmp,
			launchClientOverride: () => fakeClient,
		});
		try {
			await driver.request('initialize', {});
			await driver.request('launch', {
				rootProject: tmp,
				connectionString: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
				debugServerHost: '127.0.0.1',
				debugServerPort: mock.port,
				autoAttachTypes: ['ManagedClient', 'Server'],
				user: 'Админ',
				debugPollMinDelayMs: 10,
				debugPollMaxDelayMs: 50,
			});
			await driver.request('configurationDone', {});

			// Colleague server target stops at a breakpoint, while our client+server start in a new seance.
			mock.targetsXml = `<response>
  <id><id>colleague-1</id><seanceId>seance-colleague</seanceId><seanceNo>10</seanceNo><targetType>Server</targetType><userName>Коллега</userName></id>
  <id><id>client-own</id><seanceId>seance-own</seanceId><seanceNo>25</seanceNo><targetType>ManagedClient</targetType><userName>Админ</userName></id>
  <id><id>server-own</id><seanceId>seance-own</seanceId><seanceNo>25</seanceNo><targetType>Server</targetType><userName>Админ</userName></id>
</response>`;
			mock.pingQueue.push(`<response>
  <result>
    <cmdID>callStackFormed</cmdID>
    <stopByBP>true</stopByBP>
    <targetID><id>colleague-1</id><seanceId>seance-colleague</seanceId><seanceNo>10</seanceNo><targetType>Server</targetType><userName>Коллега</userName></targetID>
    <callStack>
      <moduleID><type>ConfigModule</type><objectID>10000000-0000-0000-0000-000000000001</objectID><propertyID>${MODULE_PROPERTY_IDS.managedApplicationModule}</propertyID></moduleID>
      <lineNo>3</lineNo>
      <presentation>${encodeBase64Utf8('Модуль : 3')}</presentation>
    </callStack>
  </result>
</response>`);
			await driver.waitFor((m) => m.type === 'event' && m.event === 'stopped', 'ev:stopped');

			// Request terminate (Stop button)
			const termResp = await driver.request('terminate', {});
			assert.equal(termResp.success, true);

			// Wait until terminateDbgTarget hits the mock server, then exit our client process.
			const deadline = Date.now() + 2000;
			let termReq: MockRequestRecord | undefined;
			while (Date.now() < deadline) {
				termReq = mock.requests.find((r) => r.url.includes('cmd=terminateDbgTarget'));
				if (termReq) {
					break;
				}
				await new Promise((r) => setTimeout(r, 15));
			}
			assert.ok(termReq, 'terminateDbgTarget must be sent for owned session');
			assert.ok(termReq.body.includes('client-own'), 'must terminate owned client target');
			assert.ok(termReq.body.includes('server-own'), 'must terminate paired owned server target');
			assert.equal(termReq.body.includes('colleague-1'), false, 'must NOT terminate colleague target');

			fakeClient.emitExit({ code: 0, signal: null });
			await driver.waitFor((m) => m.type === 'event' && m.event === 'terminated', 'ev:terminated');

			await driver.request('disconnect', { terminateDebuggee: true });
			const stepIdx = mock.requests.findIndex(
				(r) => r.url.includes('cmd=step') && r.body.includes('colleague-1') && r.body.includes('Continue')
			);
			const detachIdx = mock.requests.findIndex((r) => r.url.includes('cmd=detachDebugUI'));
			assert.ok(stepIdx >= 0, 'stopped colleague thread must be resumed with Continue on disconnect');
			assert.ok(detachIdx > stepIdx, 'Continue must be sent before detachDebugUI');
		} finally {
			driver.core.dispose();
		}
	} finally {
		await mock.stop();
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('OnecDebugSessionCore: в режиме attach targetQuit не завершает сессию отладки', async () => {
	const mock = new MockRdbgServer();
	await mock.start();
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '1c-agy-native-attach-'));

	try {
		const driver = new DapDriver({});
		try {
			await driver.request('initialize', {});
			const attachResp = await driver.request('attach', {
				rootProject: tmp,
				debugServerHost: '127.0.0.1',
				debugServerPort: mock.port,
				autoAttachTypes: ['ManagedClient', 'Server'],
				debugPollMinDelayMs: 10,
				debugPollMaxDelayMs: 50,
			});
			assert.equal(attachResp.success, true);
			await driver.request('configurationDone', {});

			mock.pingQueue.push(`<response>
  <result><cmdID>targetStarted</cmdID><targetID><id>client-a</id><seanceId>seance-a</seanceId><seanceNo>5</seanceNo><targetType>ManagedClient</targetType><userName>Админ</userName></targetID></result>
  <result><cmdID>targetQuit</cmdID><targetID><id>client-a</id><seanceId>seance-a</seanceId><seanceNo>5</seanceNo><targetType>ManagedClient</targetType><userName>Админ</userName></targetID></result>
</response>`);
			await driver.waitFor(
				(m) => m.type === 'event' && m.event === 'thread' && (m.body as { reason?: string }).reason === 'exited',
				'ev:thread:exited'
			);
			await new Promise((r) => setTimeout(r, 40));

			assert.equal(
				driver.messages.some((m) => m.type === 'event' && m.event === 'terminated'),
				false,
				'attach session must stay alive after a single targetQuit'
			);
			await driver.request('disconnect', { terminateDebuggee: false });
		} finally {
			driver.core.dispose();
		}
	} finally {
		await mock.stop();
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('launchOnecClient: возвращает LaunchedClientHandle, который ловит exit отсоединенного процесса', async () => {
	const handle = launchOnecClient({
		clientExe: process.execPath,
		connection: parseDebugConnection('Srvr="127.0.0.1";Ref="DEMOAI27";'),
		debugServerUrl: 'http://127.0.0.1:1550',
	});
	try {
		const observed = await new Promise<LaunchedClientExitInfo>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('Timed out waiting for LaunchedClientHandle.onExit')), 3000);
			handle.onExit((info) => {
				clearTimeout(timer);
				resolve(info);
			});
		});
		const info = await handle.exited;
		assert.equal(handle.hasExited, true);
		assert.equal(observed.code, info.code);
		assert.equal(handle.exitCode, info.code);
	} finally {
		handle.dispose();
	}
});
