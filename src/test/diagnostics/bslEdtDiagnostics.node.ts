/**
 * Node-тесты Этапа 4: локальная диагностика запросов в BSL (`QlInBsl`) и аннотаций расширений (`bsl.extension`).
 */
import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const nodeRequire = createRequire(__filename);
const NodeModule = nodeRequire('node:module') as {
	_load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalLoad = NodeModule._load;
NodeModule._load = function patchedLoad(request: string, parent: unknown, isMain: boolean): unknown {
	if (request === 'vscode') {
		return {
			languages: { createDiagnosticCollection: () => ({ set: () => undefined, delete: () => undefined, dispose: () => undefined }) },
			workspace: {
				textDocuments: [],
				onDidOpenTextDocument: () => ({ dispose: () => undefined }),
				onDidSaveTextDocument: () => ({ dispose: () => undefined }),
				onDidChangeTextDocument: () => ({ dispose: () => undefined }),
				onDidCloseTextDocument: () => ({ dispose: () => undefined }),
			},
			DiagnosticSeverity: { Error: 0, Warning: 1 },
		};
	}
	return originalLoad.call(this, request, parent, isMain);
};

const { analyzeBslEdtIssues, analyzeMdoCfeIssues } = require('../../features/diagnostics/bslEdtDiagnostics') as typeof import('../../features/diagnostics/bslEdtDiagnostics');

test('analyzeBslEdtIssues: пропускает корректный запрос BSL и аннотацию &ИзменениеИКонтроль с #Вставка', () => {
	const bsl = `
&ИзменениеИКонтроль("ЗаполнитьТаблицу")
Процедура кдм_ЗаполнитьТаблицу()
	Запрос = Новый Запрос;
	Запрос.Текст = "ВЫБРАТЬ ПЕРВЫЕ 50
	|	Ссылка КАК Ссылка,
	|	ВЫБОР КОГДА ПометкаУдаления ТОГДА 1 ИНАЧЕ 0 КОНЕЦ КАК Помечен
	|ИЗ
	|	Справочник.Контрагенты";
	#Вставка
	Сообщить("Ок");
	#КонецВставки
КонецПроцедуры
`;
	assert.deepEqual(analyzeBslEdtIssues(bsl), []);
});

test('analyzeBslEdtIssues: ловит ПЕРВЫЕ &Параметр, секции СКД в BSL и ошибки аннотаций CFE', () => {
	const bsl = `
&Перед("")
Процедура кдм_ПередЗаписью()
КонецПроцедуры

&ИзменениеИКонтроль("Провести")
Процедура кдм_Провести()
	Запрос.Текст = "ВЫБРАТЬ ПЕРВЫЕ &Лимит
	|	Ссылка
	|ИЗ Справочник.Номенклатура
	|{ГДЕ Ссылка В (&Список)}";
КонецПроцедуры
`;
	const issues = analyzeBslEdtIssues(bsl);
	const codes = issues.map((i) => i.code);
	assert.ok(codes.includes('bsl-ext-empty-target'));
	assert.ok(codes.includes('bsl-ext-missing-directive'));
	assert.ok(codes.includes('ql-top-parameter'));
	assert.ok(codes.includes('ql-dcs-syntax-in-bsl'));
});

test('analyzeMdoCfeIssues: находит незаимствованные ссылки в CFE .mdo', () => {
	const mdo = `<mdclass:EventSubscription><source><types>DocumentObject.Заказ</types></source></mdclass:EventSubscription>`;
	const cfeCfg = `<mdclass:Configuration><configurationExtensionPurpose>Customization</configurationExtensionPurpose></mdclass:Configuration>`;
	const issues = analyzeMdoCfeIssues(mdo, cfeCfg);
	assert.equal(issues.length, 1);
	assert.equal(issues[0].code, 'cfe-missing-adopted-ref');
});
