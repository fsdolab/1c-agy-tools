import { DEBUG_TYPE } from '../debug/debugConstants';
import { HOOKS_SCHEMA, PIPELINES_SCHEMA } from './schemaUrls';

/** Ключи клиента при прогоне тестов: тихий старт без регламентных заданий. */
export const TEST_ADDITIONAL =
	'/DisplayAllFunctions /L ru /DisableStartupDialogs /DisableStartupMessages /AllowExecuteScheduledJobs -Off';

export const HOOKS_DEFAULTS = {
	$schema: HOOKS_SCHEMA,
	version: 1 as const,
	hooks: {} as Record<string, unknown>,
};

export const PIPELINES_DEFAULTS = {
	$schema: PIPELINES_SCHEMA,
	version: 1 as const,
	pipelines: [] as unknown[],
};

export const INFOBASE_LINKS_DEFAULTS = {
	version: 1 as const,
	links: [] as unknown[],
};

export const VSCODE_LAUNCH_DEFAULTS = {
	version: '0.2.0',
	configurations: [
		{
			type: DEBUG_TYPE,
			request: 'launch',
			name: '1C-AGY: Отладка 1С (запуск)',
			rootProject: '${workspaceFolder}',
			debugServerHost: '127.0.0.1',
			debugServerPort: 1550,
			autoAttachTypes: ['ManagedClient', 'Server'],
		},
	],
};

export const DEFAULT_VRD_TEMPLATE = `<?xml version="1.0" encoding="UTF-8"?>
<point xmlns="http://v8.1c.ru/8.2/virtual-resource-system"
\t\txmlns:xs="http://www.w3.org/2001/XMLSchema"
\t\txmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
\t\tbase="/app"
\t\tib="Srvr=&quot;127.0.0.1&quot;;Ref=&quot;DEMOAI27&quot;;">
\t<ws pointEnableCommon="false"/>
\t<standardOdata enable="true"
\t\treuseSessions="autouse"
\t\tsessionMaxAge="20"
\t\tpoolSize="10"
\t\tpoolTimeout="5"/>
</point>
`;
