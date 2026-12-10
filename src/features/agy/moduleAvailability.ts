/**
 * Чистая логика определения доступности и режима работы опциональных модулей 1C-AGY Tools
 * (RAG pgvector, ClickHouse ТЖ techlog_ch, 1С:Данные data_1c, Хранилище 1С / GitLab CI).
 * Без зависимости от VS Code API — покрывается быстрыми тестами Node.js (`node --test`).
 *
 * @module moduleAvailability
 */

export type OptionalModuleId = 'rag' | 'techlogCh' | 'dataConnector' | 'repoSync' | 'runtime';

export type OptionalModuleMode = 'auto' | 'enabled' | 'disabled';

export type OptionalModuleStatusKind = 'active' | 'not_configured' | 'disabled';

export interface OptionalModuleModes {
	rag: OptionalModuleMode;
	techlogCh: OptionalModuleMode;
	dataConnector: OptionalModuleMode;
	repoSync: OptionalModuleMode;
	runtime: OptionalModuleMode;
}

export interface OptionalModuleState {
	id: OptionalModuleId;
	mode: OptionalModuleMode;
	configured: boolean;
	/** Нужно ли регистрировать соответствующий MCP-сервер в mcp_config.json. */
	registerMcp: boolean;
	status: OptionalModuleStatusKind;
	reason: string;
}

export type OptionalModulesStateMap = Record<OptionalModuleId, OptionalModuleState>;

export const DEFAULT_OPTIONAL_MODULE_MODES: Readonly<OptionalModuleModes> = {
	rag: 'auto',
	techlogCh: 'auto',
	dataConnector: 'auto',
	repoSync: 'auto',
	runtime: 'auto',
};

/** Нормализует строковое значение настройки модуля в `auto | enabled | disabled`. */
export function normalizeOptionalModuleMode(raw: unknown): OptionalModuleMode {
	if (typeof raw !== 'string') {
		return 'auto';
	}
	const value = raw.trim().toLowerCase();
	if (value === 'enabled' || value === 'true' || value === 'on') {
		return 'enabled';
	}
	if (value === 'disabled' || value === 'false' || value === 'off') {
		return 'disabled';
	}
	return 'auto';
}

function nonEmpty(value: string | undefined): boolean {
	return typeof value === 'string' && value.trim().length > 0;
}

function buildState(
	id: OptionalModuleId,
	mode: OptionalModuleMode,
	configured: boolean,
	configuredLabel: string,
	missingHint: string
): OptionalModuleState {
	if (mode === 'disabled') {
		return {
			id,
			mode,
			configured,
			registerMcp: false,
			status: 'disabled',
			reason: 'Отключён в настройках (1c-agy-tools.modules.*)',
		};
	}
	if (configured) {
		return {
			id,
			mode,
			configured: true,
			registerMcp: true,
			status: 'active',
			reason: configuredLabel,
		};
	}
	return {
		id,
		mode,
		configured: false,
		// В режиме auto не регистрируем пустой MCP, чтобы IDE не поднимала лишние процессы;
		// в режиме enabled регистрируем, а сам MCP отвечает graceful not_configured.
		registerMcp: mode === 'enabled',
		status: 'not_configured',
		reason: missingHint,
	};
}

/**
 * Вычисляет состояние всех опциональных модулей на основе настроек и переменных `.env`.
 */
export function evaluateOptionalModules(
	modes: Partial<Record<OptionalModuleId, unknown>>,
	env: Readonly<Record<string, string | undefined>>
): OptionalModulesStateMap {
	const ragMode = normalizeOptionalModuleMode(modes.rag);
	const techlogMode = normalizeOptionalModuleMode(modes.techlogCh);
	const dataMode = normalizeOptionalModuleMode(modes.dataConnector);
	const repoMode = normalizeOptionalModuleMode(modes.repoSync);
	const runtimeMode = normalizeOptionalModuleMode(modes.runtime);

	const ragConfigured = nonEmpty(env.PGPASSWORD) && nonEmpty(env.PGHOST ?? 'localhost');
	const techlogConfigured = nonEmpty(env.TECHLOG_CH_URL);
	const dataConfigured = nonEmpty(env.DATA_IB_URL);
	const repoConfigured =
		nonEmpty(env.SYNC_IB_CONNECTION) &&
		(nonEmpty(env.SYNC_REPO_CFG_URL) || nonEmpty(env.SYNC_REPO_EXT_URL));
	const runtimeConfigured =
		nonEmpty(env.DEV_IB_CONNECTION) || nonEmpty(env.ONEC_BIN_PATH) || nonEmpty(env.EDT_CLI_PATH);

	return {
		rag: buildState(
			'rag',
			ragMode,
			ragConfigured,
			`Настроен (${env.PGHOST || 'localhost'}:${env.PGPORT || '5433'}/${env.PGDATABASE || 'rag_1c_db'})`,
			'Опционально: укажите PGHOST и PGPASSWORD в .env для подключения базы знаний pgvector'
		),
		techlogCh: buildState(
			'techlogCh',
			techlogMode,
			techlogConfigured,
			`Настроен (${env.TECHLOG_CH_URL})`,
			'Опционально: укажите TECHLOG_CH_URL в .env для анализа ТЖ 1С в ClickHouse'
		),
		dataConnector: buildState(
			'dataConnector',
			dataMode,
			dataConfigured,
			`Настроен (${env.DATA_IB_URL})`,
			'Опционально: укажите DATA_IB_URL в .env для read-only доступа к данным 1С (hs/agydata)'
		),
		repoSync: buildState(
			'repoSync',
			repoMode,
			repoConfigured,
			`Настроен (ветка ${env.SYNC_TARGET_BRANCH || '1C-REP'})`,
			'Опционально: укажите SYNC_IB_CONNECTION и URL Хранилища 1С на вкладке 6'
		),
		runtime: buildState(
			'runtime',
			runtimeMode,
			runtimeConfigured,
			`Настроен (${env.DEV_IB_CONNECTION ? 'DEV_IB' : env.ONEC_BIN_PATH ? '1cv8' : '1cedtcli'})`,
			'Опционально: укажите DEV_IB_CONNECTION, ONEC_BIN_PATH или EDT_CLI_PATH в .env для MCP runtime_1c'
		),
	};
}

/**
 * Формирует безопасную (без паролей/токенов) сводку статуса опциональных модулей
 * для копирования в диагностику окружения.
 */
export function formatModulesSummaryLines(states: OptionalModulesStateMap): string[] {
	const labels: Record<OptionalModuleId, string> = {
		rag: 'RAG pgvector (rag_1c)',
		techlogCh: 'ClickHouse ТЖ (techlog_ch)',
		dataConnector: '1С:Данные HTTP (data_1c)',
		repoSync: 'Хранилище 1С / GitLab CI',
		runtime: '1С:Рантайм и тесты (runtime_1c)',
	};
	return (Object.keys(labels) as OptionalModuleId[]).map((id) => {
		const st = states[id];
		const badge =
			st.status === 'active'
				? 'активен'
				: st.status === 'disabled'
					? 'отключён'
					: 'не настроен (опционально)';
		return `- ${labels[id]}: ${badge} [режим: ${st.mode}]`;
	});
}
