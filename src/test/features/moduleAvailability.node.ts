/**
 * Тесты чистой логики доступности опциональных модулей 1C-AGY Tools (graceful degradation).
 * Запуск: npm run compile && node --test out/test/features/moduleAvailability.node.js
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
	evaluateOptionalModules,
	formatModulesSummaryLines,
	normalizeOptionalModuleMode,
} from '../../features/agy/moduleAvailability';

describe('moduleAvailability', () => {
	test('normalizeOptionalModuleMode корректно разбирает auto/enabled/disabled', () => {
		assert.equal(normalizeOptionalModuleMode(undefined), 'auto');
		assert.equal(normalizeOptionalModuleMode(''), 'auto');
		assert.equal(normalizeOptionalModuleMode('AUTO'), 'auto');
		assert.equal(normalizeOptionalModuleMode('enabled'), 'enabled');
		assert.equal(normalizeOptionalModuleMode('true'), 'enabled');
		assert.equal(normalizeOptionalModuleMode('disabled'), 'disabled');
		assert.equal(normalizeOptionalModuleMode('off'), 'disabled');
	});

	test('в режиме auto без .env все опциональные модули не регистрируют MCP и не падают', () => {
		const states = evaluateOptionalModules({}, {});
		for (const id of ['rag', 'techlogCh', 'dataConnector', 'repoSync', 'runtime'] as const) {
			assert.equal(states[id].status, 'not_configured');
			assert.equal(states[id].configured, false);
			assert.equal(states[id].registerMcp, false);
		}
	});

	test('в режиме auto настроенные модули активируются автоматически', () => {
		const states = evaluateOptionalModules(
			{ rag: 'auto', techlogCh: 'auto', dataConnector: 'auto', repoSync: 'auto', runtime: 'auto' },
			{
				PGHOST: 'localhost',
				PGPORT: '5433',
				PGDATABASE: 'rag_1c_db',
				PGPASSWORD: 'secret',
				TECHLOG_CH_URL: 'http://127.0.0.1:8123',
				DATA_IB_URL: 'http://127.0.0.1:8080/MyBase/hs/agydata',
				SYNC_IB_CONNECTION: 'Srvr="127.0.0.1";Ref="MyBase-STR";',
				SYNC_REPO_CFG_URL: 'tcp://1c-repo.example.local:2042/proj/cfg',
				DEV_IB_CONNECTION: 'Srvr="127.0.0.1";Ref="MyBase_DEV";',
			}
		);
		assert.equal(states.rag.status, 'active');
		assert.equal(states.rag.registerMcp, true);
		assert.equal(states.techlogCh.status, 'active');
		assert.equal(states.techlogCh.registerMcp, true);
		assert.equal(states.dataConnector.status, 'active');
		assert.equal(states.dataConnector.registerMcp, true);
		assert.equal(states.repoSync.status, 'active');
		assert.equal(states.runtime.status, 'active');
		assert.equal(states.runtime.registerMcp, true);
	});

	test('режим disabled отключает модуль даже при наличии настроек в .env', () => {
		const states = evaluateOptionalModules(
			{ rag: 'disabled', techlogCh: 'disabled' },
			{ PGHOST: 'localhost', PGPASSWORD: 'secret', TECHLOG_CH_URL: 'http://127.0.0.1:8123' }
		);
		assert.equal(states.rag.status, 'disabled');
		assert.equal(states.rag.registerMcp, false);
		assert.equal(states.techlogCh.status, 'disabled');
		assert.equal(states.techlogCh.registerMcp, false);
	});

	test('режим enabled разрешает регистрацию MCP даже без заполненных кредов (graceful fallback)', () => {
		const states = evaluateOptionalModules({ techlogCh: 'enabled' }, {});
		assert.equal(states.techlogCh.status, 'not_configured');
		assert.equal(states.techlogCh.registerMcp, true);
	});

	test('formatModulesSummaryLines не раскрывает пароли и секреты', () => {
		const states = evaluateOptionalModules(
			{ rag: 'auto', techlogCh: 'disabled' },
			{ PGHOST: 'localhost', PGPASSWORD: 'SUPER_SECRET_PASSWORD' }
		);
		const text = formatModulesSummaryLines(states).join('\n');
		assert.ok(!text.includes('SUPER_SECRET_PASSWORD'));
		assert.ok(text.includes('RAG pgvector (rag_1c): активен'));
		assert.ok(text.includes('ClickHouse ТЖ (techlog_ch): отключён'));
	});
});
