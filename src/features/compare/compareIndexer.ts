/**
 * Быстрый многопоточный индексатор источников 1C:EDT для движка сравнения.
 *
 * Сканирует все каталоги объектов EDT в `srcDir`, вычисляет детерминированный SHA-1
 * `aggregateHash` через пул `node:worker_threads` (с автоматическим fallback на in-process,
 * если `out/features/compare/compareScanWorker.js` ещё не скомпилирован),
 * собирает привязки к подсистемам и правила поддержки `Configuration.distr`.
 *
 * Чистый Node-модуль без импорта `vscode`.
 *
 * @module compareIndexer
 */

import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { isMainThread, Worker } from 'node:worker_threads';
import { EDT_SUPPORT_RULES_FILE, parseEdtSupportRulesXml, type EdtSupportRulesModel } from '../metadata/edtSupportRules';
import {
	DEFAULT_COMPARE_SCAN_CONCURRENCY,
	scanCompareObjectsInProcess,
	type CompareWorkerObjectInput,
	type CompareWorkerObjectOutput,
} from './compareScanWorker';
import type {
	CompareProgressInfo,
	IndexedObjectEntry,
	IndexedSourceSnapshot,
	IndexedSubsystemInfo,
} from './compareTypes';

export const COMPARE_WORKER_POOL_THRESHOLD = 200;

export interface CompareCollectionFolderSpec {
	readonly folder: string;
	readonly mdType: string;
}

export const COMPARE_COLLECTION_FOLDERS: readonly CompareCollectionFolderSpec[] = [
	{ folder: 'Subsystems', mdType: 'Subsystem' },
	{ folder: 'CommonModules', mdType: 'CommonModule' },
	{ folder: 'SessionParameters', mdType: 'SessionParameter' },
	{ folder: 'Roles', mdType: 'Role' },
	{ folder: 'CommonAttributes', mdType: 'CommonAttribute' },
	{ folder: 'ExchangePlans', mdType: 'ExchangePlan' },
	{ folder: 'FilterCriteria', mdType: 'FilterCriterion' },
	{ folder: 'EventSubscriptions', mdType: 'EventSubscription' },
	{ folder: 'ScheduledJobs', mdType: 'ScheduledJob' },
	{ folder: 'Bots', mdType: 'Bot' },
	{ folder: 'FunctionalOptions', mdType: 'FunctionalOption' },
	{ folder: 'FunctionalOptionsParameters', mdType: 'FunctionalOptionsParameter' },
	{ folder: 'DefinedTypes', mdType: 'DefinedType' },
	{ folder: 'SettingsStorages', mdType: 'SettingsStorage' },
	{ folder: 'CommonCommands', mdType: 'CommonCommand' },
	{ folder: 'CommandGroups', mdType: 'CommandGroup' },
	{ folder: 'CommonForms', mdType: 'CommonForm' },
	{ folder: 'CommonTemplates', mdType: 'CommonTemplate' },
	{ folder: 'CommonPictures', mdType: 'CommonPicture' },
	{ folder: 'XDTOPackages', mdType: 'XDTOPackage' },
	{ folder: 'WebServices', mdType: 'WebService' },
	{ folder: 'HTTPServices', mdType: 'HTTPService' },
	{ folder: 'Interfaces', mdType: 'Interface' },
	{ folder: 'WSReferences', mdType: 'WSReference' },
	{ folder: 'WebSocketClients', mdType: 'WebSocketClient' },
	{ folder: 'IntegrationServices', mdType: 'IntegrationService' },
	{ folder: 'StyleItems', mdType: 'StyleItem' },
	{ folder: 'Styles', mdType: 'Style' },
	{ folder: 'Languages', mdType: 'Language' },
	{ folder: 'PaletteColors', mdType: 'PaletteColor' },
	{ folder: 'Queues', mdType: 'Queue' },
	{ folder: 'Constants', mdType: 'Constant' },
	{ folder: 'Catalogs', mdType: 'Catalog' },
	{ folder: 'Documents', mdType: 'Document' },
	{ folder: 'DocumentNumerators', mdType: 'DocumentNumerator' },
	{ folder: 'Sequences', mdType: 'Sequence' },
	{ folder: 'DocumentJournals', mdType: 'DocumentJournal' },
	{ folder: 'Enums', mdType: 'Enum' },
	{ folder: 'Reports', mdType: 'Report' },
	{ folder: 'DataProcessors', mdType: 'DataProcessor' },
	{ folder: 'ChartsOfCharacteristicTypes', mdType: 'ChartOfCharacteristicTypes' },
	{ folder: 'ChartsOfAccounts', mdType: 'ChartOfAccounts' },
	{ folder: 'ChartsOfCalculationTypes', mdType: 'ChartOfCalculationTypes' },
	{ folder: 'InformationRegisters', mdType: 'InformationRegister' },
	{ folder: 'AccumulationRegisters', mdType: 'AccumulationRegister' },
	{ folder: 'AccountingRegisters', mdType: 'AccountingRegister' },
	{ folder: 'CalculationRegisters', mdType: 'CalculationRegister' },
	{ folder: 'BusinessProcesses', mdType: 'BusinessProcess' },
	{ folder: 'Tasks', mdType: 'Task' },
	{ folder: 'ExternalDataSources', mdType: 'ExternalDataSource' },
	{ folder: 'ExternalDataProcessors', mdType: 'ExternalDataProcessor' },
	{ folder: 'ExternalReports', mdType: 'ExternalReport' },
];

export interface IndexCompareSourceOptions {
	readonly label?: string;
	readonly useWorkers?: boolean;
	readonly concurrency?: number;
	readonly workerThreshold?: number;
	readonly signal?: AbortSignal;
	readonly onProgress?: (info: CompareProgressInfo) => void;
}

/**
 * Находит скомпилированный файл воркера `compareScanWorker.js` для `node:worker_threads`.
 * Возвращает `undefined`, если скрипт запущен без предварительной сборки `out/`.
 */
export function resolveCompareScanWorkerPath(): string | undefined {
	const candidates = [
		path.resolve(__dirname, 'compareScanWorker.js'),
		path.resolve(__dirname, 'features', 'compare', 'compareScanWorker.js'),
		path.resolve(__dirname, '..', '..', 'features', 'compare', 'compareScanWorker.js'),
		path.resolve(__dirname, '..', '..', '..', 'out', 'features', 'compare', 'compareScanWorker.js'),
		path.resolve(process.cwd(), 'out', 'features', 'compare', 'compareScanWorker.js'),
	];
	for (const candidate of candidates) {
		try {
			if (fssync.statSync(candidate).isFile()) {
				return candidate;
			}
		} catch {
			// continue
		}
	}
	return undefined;
}

async function runCompareWorkerPool(
	workerPath: string,
	items: readonly CompareWorkerObjectInput[],
	concurrency: number,
	signal?: AbortSignal
): Promise<CompareWorkerObjectOutput[]> {
	const cpuCount = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
	const poolSize = Math.max(1, Math.min(4, cpuCount || 2, Math.ceil(items.length / 100)));
	const chunkSize = Math.max(64, Math.ceil(items.length / (poolSize * 2)));
	const chunks: Array<{ readonly chunkId: number; readonly start: number; readonly items: CompareWorkerObjectInput[] }> = [];
	for (let i = 0; i < items.length; i += chunkSize) {
		chunks.push({
			chunkId: chunks.length,
			start: i,
			items: items.slice(i, i + chunkSize),
		});
	}

	const output = new Array<CompareWorkerObjectOutput>(items.length);

	return new Promise((resolve, reject) => {
		let nextChunkIdx = 0;
		let finishedChunks = 0;
		let settled = false;
		const workers: Worker[] = [];

		const terminateAll = (): void => {
			for (const w of workers) {
				void w.terminate().catch(() => undefined);
			}
		};

		const fail = (err: Error): void => {
			if (settled) {
				return;
			}
			settled = true;
			if (signal && onAbort) {
				signal.removeEventListener('abort', onAbort);
			}
			terminateAll();
			reject(err);
		};

		const onAbort = (): void => {
			fail(new Error('Индексация источника сравнения отменена.'));
		};

		if (signal) {
			if (signal.aborted) {
				reject(new Error('Индексация источника сравнения отменена.'));
				return;
			}
			signal.addEventListener('abort', onAbort, { once: true });
		}

		const dispatchNext = (worker: Worker): void => {
			if (settled) {
				return;
			}
			if (nextChunkIdx >= chunks.length) {
				return;
			}
			const chunk = chunks[nextChunkIdx];
			nextChunkIdx += 1;
			worker.postMessage({
				chunkId: chunk.chunkId,
				items: chunk.items,
				concurrency,
			});
		};

		for (let i = 0; i < poolSize; i += 1) {
			let worker: Worker;
			try {
				worker = new Worker(workerPath);
			} catch (err) {
				fail(err instanceof Error ? err : new Error(String(err)));
				return;
			}
			workers.push(worker);

			worker.on('message', (msg: { chunkId: number; results?: CompareWorkerObjectOutput[]; error?: string }) => {
				if (settled) {
					return;
				}
				if (msg.error) {
					fail(new Error(msg.error));
					return;
				}
				const chunk = chunks[msg.chunkId];
				const results = msg.results ?? [];
				for (let k = 0; k < results.length; k += 1) {
					output[chunk.start + k] = results[k];
				}
				finishedChunks += 1;
				if (finishedChunks >= chunks.length) {
					settled = true;
					if (signal && onAbort) {
						signal.removeEventListener('abort', onAbort);
					}
					terminateAll();
					resolve(output);
					return;
				}
				dispatchNext(worker);
			});

			worker.on('error', (err) => {
				fail(err instanceof Error ? err : new Error(String(err)));
			});

			worker.on('exit', (code) => {
				if (!settled && code !== 0) {
					fail(new Error(`Worker compareScanWorker завершился с кодом ${code}.`));
				}
			});

			dispatchNext(worker);
		}
	});
}

async function safeReadDir(dirPath: string): Promise<fssync.Dirent[]> {
	try {
		return await fs.readdir(dirPath, { withFileTypes: true });
	} catch {
		return [];
	}
}

async function discoverObjectsInSrcDir(srcDir: string): Promise<CompareWorkerObjectInput[]> {
	const inputs: CompareWorkerObjectInput[] = [];

	// 1. Корневой объект Configuration
	const cfgDir = path.join(srcDir, 'Configuration');
	const cfgMdo = path.join(cfgDir, 'Configuration.mdo');
	if (fssync.existsSync(cfgMdo)) {
		inputs.push({
			id: 'Configuration.Configuration',
			mdType: 'Configuration',
			dirName: 'Configuration',
			objDir: cfgDir,
			mdoPath: cfgMdo,
			mdoRelPath: 'Configuration/Configuration.mdo',
			dirRelPath: 'Configuration',
		});
	}

	// 2. Все коллекции метаданных EDT
	const folderTasks = COMPARE_COLLECTION_FOLDERS.map(async (spec) => {
		const folderDir = path.join(srcDir, spec.folder);
		const entries = await safeReadDir(folderDir);
		const local: CompareWorkerObjectInput[] = [];
		for (const entry of entries) {
			if (!entry.isDirectory() || entry.name.startsWith('.')) {
				continue;
			}
			const objDir = path.join(folderDir, entry.name);
			const mdoPath = path.join(objDir, `${entry.name}.mdo`);
			const dirRelPath = `${spec.folder}/${entry.name}`;
			const mdoRelPath = `${dirRelPath}/${entry.name}.mdo`;
			local.push({
				id: `${spec.mdType}.${entry.name}`,
				mdType: spec.mdType,
				dirName: entry.name,
				objDir,
				mdoPath,
				mdoRelPath,
				dirRelPath,
			});
		}
		return local;
	});

	const groups = await Promise.all(folderTasks);
	for (const group of groups) {
		for (const item of group) {
			inputs.push(item);
		}
	}
	return inputs;
}

async function readSupportRulesDirect(srcDir: string): Promise<EdtSupportRulesModel | undefined> {
	const distrPath = path.join(srcDir, 'Configuration', EDT_SUPPORT_RULES_FILE);
	try {
		const bytes = await fs.readFile(distrPath);
		return parseEdtSupportRulesXml(bytes);
	} catch {
		return undefined;
	}
}

/**
 * Индексирует канонический каталог EDT `src/` в `IndexedSourceSnapshot`.
 */
export async function indexCompareSource(
	srcDir: string,
	options: IndexCompareSourceOptions = {}
): Promise<IndexedSourceSnapshot> {
	if (options.signal?.aborted) {
		throw new Error('Индексация источника сравнения отменена.');
	}
	const startedAt = Date.now();
	const resolvedSrcDir = path.resolve(srcDir);
	const label = options.label ?? path.basename(resolvedSrcDir);

	options.onProgress?.({
		phase: 'indexing',
		message: `Индексация объектов «${label}»…`,
	});

	const [inputs, supportRules] = await Promise.all([
		discoverObjectsInSrcDir(resolvedSrcDir),
		readSupportRulesDirect(resolvedSrcDir),
	]);

	if (options.signal?.aborted) {
		throw new Error('Индексация источника сравнения отменена.');
	}

	const concurrency = options.concurrency ?? DEFAULT_COMPARE_SCAN_CONCURRENCY;
	const threshold = options.workerThreshold ?? COMPARE_WORKER_POOL_THRESHOLD;
	const workerPath =
		isMainThread && options.useWorkers !== false && inputs.length >= threshold
			? resolveCompareScanWorkerPath()
			: undefined;

	let rawResults: CompareWorkerObjectOutput[];
	let usedWorkers = false;
	if (workerPath) {
		try {
			rawResults = await runCompareWorkerPool(workerPath, inputs, concurrency, options.signal);
			usedWorkers = true;
		} catch (err) {
			if (options.signal?.aborted) {
				throw err;
			}
			rawResults = await scanCompareObjectsInProcess(inputs, concurrency);
		}
	} else {
		rawResults = await scanCompareObjectsInProcess(inputs, concurrency);
	}

	// Построение карты подсистем и принадлежности объектов
	const subsystems: IndexedSubsystemInfo[] = [];
	const subsystemMap = new Map<string, string[]>();

	for (const item of rawResults) {
		if (item.mdType === 'Subsystem') {
			const subId = `Subsystem.${item.name}`;
			const content = item.subsystemContent ?? [];
			subsystems.push({
				id: subId,
				name: item.name,
				title: item.synonym || item.name,
				content,
			});
			for (const ref of content) {
				let list = subsystemMap.get(ref);
				if (!list) {
					list = [];
					subsystemMap.set(ref, list);
				}
				if (!list.includes(item.name)) {
					list.push(item.name);
				}
			}
		}
	}

	const objects: IndexedObjectEntry[] = [];
	const byId = new Map<string, IndexedObjectEntry>();
	const byUuid = new Map<string, IndexedObjectEntry>();

	for (const item of rawResults) {
		const fqn = `${item.mdType}.${item.name}`;
		const subIds = subsystemMap.get(fqn) ?? [];
		const entry: IndexedObjectEntry = {
			id: item.id,
			mdType: item.mdType,
			name: item.name,
			uuid: item.uuid,
			...(item.synonym ? { synonym: item.synonym } : {}),
			mdoRelPath: item.mdoRelPath,
			dirRelPath: item.dirRelPath,
			aggregateHash: item.aggregateHash,
			files: item.files,
			subsystemIds: subIds,
		};
		objects.push(entry);
		byId.set(entry.id, entry);
		if (entry.uuid) {
			byUuid.set(entry.uuid.toLowerCase(), entry);
		}
	}

	return {
		label,
		srcDir: resolvedSrcDir,
		objects,
		byId,
		byUuid,
		subsystems,
		subsystemIdsByObject: subsystemMap,
		...(supportRules ? { supportRules } : {}),
		stats: {
			totalObjects: objects.length,
			durationMs: Date.now() - startedAt,
			usedWorkers,
		},
	};
}
