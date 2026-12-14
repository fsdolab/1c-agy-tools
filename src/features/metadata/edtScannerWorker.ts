/**
 * Worker-поток (`node:worker_threads`) для параллельного сканирования `.mdo` шапок,
 * структур объектов (`ObjectStructureSummary`) и команд конфигурации 1C:EDT.
 *
 * ВАЖНО: модуль НЕ должен импортировать `vscode` ни прямо, ни косвенно.
 *
 * @module edtScannerWorker
 */

import { isMainThread, parentPort } from 'node:worker_threads';
import {
	DEFAULT_COMMANDS_SCAN_CONCURRENCY,
	DEFAULT_HEADER_SCAN_CONCURRENCY,
	scanCommandObjectsInProcess,
	scanMdoHeadersInProcess,
	scanObjectStructuresInProcess,
	type CommandObjectScanInput,
	type HeaderScanInput,
	type StructureScanInput,
} from './edtFastScanner';

export type EdtScannerWorkerRequest =
	| {
		readonly task: 'scanHeaders';
		readonly chunkId: number;
		readonly items: readonly HeaderScanInput[];
	}
	| {
		readonly task: 'scanStructures';
		readonly chunkId: number;
		readonly items: readonly StructureScanInput[];
	}
	| {
		readonly task: 'scanCommands';
		readonly chunkId: number;
		readonly items: readonly CommandObjectScanInput[];
	};

export async function handleEdtScannerWorkerRequest(req: EdtScannerWorkerRequest): Promise<unknown[]> {
	switch (req.task) {
		case 'scanHeaders':
			return scanMdoHeadersInProcess(req.items, DEFAULT_HEADER_SCAN_CONCURRENCY);
		case 'scanStructures':
			return scanObjectStructuresInProcess(req.items, DEFAULT_HEADER_SCAN_CONCURRENCY);
		case 'scanCommands':
			return scanCommandObjectsInProcess(req.items, DEFAULT_COMMANDS_SCAN_CONCURRENCY);
	}
}

if (!isMainThread && parentPort) {
	const port = parentPort;
	port.on('message', (req: EdtScannerWorkerRequest) => {
		void handleEdtScannerWorkerRequest(req)
			.then((results) => {
				port.postMessage({ chunkId: req.chunkId, results });
			})
			.catch((err: unknown) => {
				port.postMessage({
					chunkId: req.chunkId,
					error: err instanceof Error ? err.message : String(err),
				});
			});
	});
}
