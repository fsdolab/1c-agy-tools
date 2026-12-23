/**
 * Worker-поток (`node:worker_threads`) для параллельной индексации объектов EDT
 * при сравнении конфигураций: 4 КБ шапка `.mdo` + SHA-1 содержимого каталога объекта (`aggregateHash`).
 *
 * Чистый Node-модуль без импорта `vscode`.
 *
 * @module compareScanWorker
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isMainThread, parentPort } from 'node:worker_threads';
import type { IndexedObjectFile } from './compareTypes';

export const DEFAULT_COMPARE_SCAN_CONCURRENCY = 64;
const HEAD_INITIAL_BYTES = 4096;
const HEAD_EXPANDED_BYTES = 16384;

const HEADER_STOP_TAGS = new Set([
	'attributes',
	'tabularSections',
	'forms',
	'templates',
	'commands',
	'dimensions',
	'resources',
	'enumValues',
	'recalculations',
	'addressingAttributes',
	'columns',
	'accountingFlags',
	'extDimensionAccountingFlags',
	'operations',
	'urlTemplates',
	'channels',
	'tables',
	'cubes',
	'functions',
	'predefined',
]);

const IGNORED_FILE_NAMES = new Set(['.ds_store', 'thumbs.db']);

export interface CompareWorkerObjectInput {
	readonly id: string;
	readonly mdType: string;
	readonly dirName: string;
	readonly objDir: string;
	readonly mdoPath: string;
	readonly mdoRelPath: string;
	readonly dirRelPath: string;
}

export interface CompareWorkerObjectOutput {
	readonly id: string;
	readonly mdType: string;
	readonly name: string;
	readonly uuid: string;
	readonly synonym?: string;
	readonly mdoRelPath: string;
	readonly dirRelPath: string;
	readonly aggregateHash: string;
	readonly files: readonly IndexedObjectFile[];
	readonly subsystemContent?: readonly string[];
}

export interface CompareWorkerRequest {
	readonly chunkId: number;
	readonly items: readonly CompareWorkerObjectInput[];
	readonly concurrency?: number;
}

function decodeXmlEntitiesFast(text: string): string {
	if (!text.includes('&')) {
		return text;
	}
	return text
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, '&');
}

interface ParsedHeaderMini {
	readonly mdType: string;
	readonly uuid: string;
	readonly name: string;
	readonly synonym: string;
	readonly rootClosed: boolean;
	readonly stoppedOnCollection: boolean;
	readonly openTargetTag: string;
	readonly seenName: boolean;
	readonly seenSynonym: boolean;
}

export function parseMdoHeader4K(text: string, fallbackType: string, fallbackName: string): ParsedHeaderMini {
	const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	const rootOpen = /<mdclass:([A-Za-z0-9_]+)\b([^>]*)>/.exec(clean);
	const mdType = rootOpen?.[1] || fallbackType;
	const uuidMatch = rootOpen ? /\buuid="([^"]+)"/.exec(rootOpen[2]) : /\buuid="([^"]+)"/.exec(clean);
	const uuid = uuidMatch?.[1] ?? '';

	let name = '';
	let synonym = '';
	let fallbackSyn = '';
	let seenName = false;
	let seenSynonym = false;
	let rootClosed = false;
	let stoppedOnCollection = false;

	const bodyStart = rootOpen ? rootOpen.index + rootOpen[0].length : 0;
	let depth = 0;
	let pos = bodyStart;
	let currentTag = '';
	let currentInnerStart = -1;

	while (pos < clean.length) {
		const lt = clean.indexOf('<', pos);
		if (lt < 0) {
			break;
		}
		if (clean.startsWith('<!--', lt)) {
			const endComment = clean.indexOf('-->', lt + 4);
			if (endComment < 0) {
				break;
			}
			pos = endComment + 3;
			continue;
		}
		if (clean.startsWith('<?', lt)) {
			const endPi = clean.indexOf('?>', lt + 2);
			if (endPi < 0) {
				break;
			}
			pos = endPi + 2;
			continue;
		}
		const gt = clean.indexOf('>', lt + 1);
		if (gt < 0) {
			break;
		}
		const tagBody = clean.slice(lt + 1, gt);
		const tagEnd = gt + 1;

		if (tagBody.startsWith('/')) {
			if (depth === 0) {
				rootClosed = true;
				break;
			}
			depth -= 1;
			if (depth === 0 && currentTag) {
				const inner = clean.slice(currentInnerStart, lt);
				if (currentTag === 'name') {
					seenName = true;
					if (!name) {
						name = decodeXmlEntitiesFast(inner).trim();
					}
				} else if (currentTag === 'synonym') {
					seenSynonym = true;
					const kMatch = /<key>([^<]*)<\/key>/.exec(inner);
					const vMatch = /<value>([^<]*)<\/value>/.exec(inner);
					const k = kMatch ? decodeXmlEntitiesFast(kMatch[1]).trim().toLowerCase() : '';
					const v = vMatch ? decodeXmlEntitiesFast(vMatch[1]) : '';
					if (!fallbackSyn && v) {
						fallbackSyn = v;
					}
					if (k === 'ru' && v && !synonym) {
						synonym = v;
					}
				}
				currentTag = '';
				currentInnerStart = -1;
			}
			pos = tagEnd;
			continue;
		}

		const selfClosing = tagBody.trimEnd().endsWith('/');
		if (!selfClosing) {
			if (depth === 0) {
				const nm = /^([A-Za-z_][A-Za-z0-9_.:-]*)/.exec(tagBody);
				const tagName = nm ? nm[1] : '';
				if (HEADER_STOP_TAGS.has(tagName)) {
					stoppedOnCollection = true;
					break;
				}
				if (tagName === 'name' || tagName === 'synonym') {
					currentTag = tagName;
					currentInnerStart = tagEnd;
				}
			}
			depth += 1;
		}
		pos = tagEnd;
	}

	return {
		mdType,
		uuid,
		name: name || fallbackName,
		synonym: synonym || fallbackSyn,
		rootClosed,
		stoppedOnCollection,
		openTargetTag: currentTag,
		seenName,
		seenSynonym,
	};
}

export async function readMdoHeader4K(mdoPath: string, fallbackType: string, fallbackName: string): Promise<ParsedHeaderMini> {
	let fd: fs.FileHandle | undefined;
	try {
		fd = await fs.open(mdoPath, 'r');
		const st = await fd.stat();
		const allocLen = Math.min(HEAD_EXPANDED_BYTES, Math.max(HEAD_INITIAL_BYTES, st.size));
		const buf = Buffer.allocUnsafe(allocLen);
		const first = await fd.read(buf, 0, Math.min(HEAD_INITIAL_BYTES, allocLen), 0);
		let totalRead = first.bytesRead;
		let parsed = parseMdoHeader4K(buf.subarray(0, totalRead).toString('utf8'), fallbackType, fallbackName);

		const needsExpand =
			totalRead >= HEAD_INITIAL_BYTES &&
			st.size > totalRead &&
			!parsed.rootClosed &&
			!parsed.stoppedOnCollection &&
			(parsed.openTargetTag !== '' || !parsed.seenName || !parsed.seenSynonym);

		if (needsExpand && buf.length > totalRead) {
			const second = await fd.read(buf, totalRead, buf.length - totalRead, totalRead);
			if (second.bytesRead > 0) {
				totalRead += second.bytesRead;
				parsed = parseMdoHeader4K(buf.subarray(0, totalRead).toString('utf8'), fallbackType, fallbackName);
			}
		}
		return parsed;
	} catch {
		return {
			mdType: fallbackType,
			uuid: '',
			name: fallbackName,
			synonym: '',
			rootClosed: false,
			stoppedOnCollection: false,
			openTargetTag: '',
			seenName: false,
			seenSynonym: false,
		};
	} finally {
		if (fd) {
			await fd.close().catch(() => undefined);
		}
	}
}

async function collectFilesRecursive(
	rootDir: string,
	currentDir: string,
	outRelPaths: string[]
): Promise<void> {
	let entries;
	try {
		entries = await fs.readdir(currentDir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const lower = entry.name.toLowerCase();
		if (IGNORED_FILE_NAMES.has(lower)) {
			continue;
		}
		const full = path.join(currentDir, entry.name);
		if (entry.isDirectory()) {
			await collectFilesRecursive(rootDir, full, outRelPaths);
		} else if (entry.isFile()) {
			const rel = path.relative(rootDir, full).replace(/\\/g, '/');
			outRelPaths.push(rel);
		}
	}
}

function extractSubsystemContents(xmlText: string): string[] {
	const contents: string[] = [];
	const re = /<content>([^<]+)<\/content>/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(xmlText)) !== null) {
		const val = decodeXmlEntitiesFast(m[1]).trim();
		if (val) {
			contents.push(val);
		}
	}
	return contents;
}

async function scanSingleCompareObject(item: CompareWorkerObjectInput): Promise<CompareWorkerObjectOutput> {
	const relPaths: string[] = [];
	await collectFilesRecursive(item.objDir, item.objDir, relPaths);
	relPaths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

	const aggregateHasher = crypto.createHash('sha1');
	const files: IndexedObjectFile[] = [];
	const mdoBaseLower = path.basename(item.mdoPath).toLowerCase();
	let header: ParsedHeaderMini | undefined;
	let subsystemContent: string[] | undefined;

	for (const relPath of relPaths) {
		const fullPath = path.join(item.objDir, relPath);
		let bytes: Buffer;
		try {
			bytes = await fs.readFile(fullPath);
		} catch {
			continue;
		}
		const fileSha1 = crypto.createHash('sha1').update(bytes).digest('hex');
		files.push({
			relPath,
			sha1: fileSha1,
			size: bytes.length,
		});
		aggregateHasher.update(relPath, 'utf8');
		aggregateHasher.update('\0', 'utf8');
		aggregateHasher.update(bytes);
		aggregateHasher.update('\0', 'utf8');

		if (relPath.toLowerCase() === mdoBaseLower) {
			const headInitial = bytes.length > HEAD_INITIAL_BYTES ? bytes.subarray(0, HEAD_INITIAL_BYTES) : bytes;
			let parsedHead = parseMdoHeader4K(headInitial.toString('utf8'), item.mdType, item.dirName);
			if (
				bytes.length > HEAD_INITIAL_BYTES &&
				!parsedHead.rootClosed &&
				!parsedHead.stoppedOnCollection &&
				(parsedHead.openTargetTag !== '' || !parsedHead.seenName || !parsedHead.seenSynonym)
			) {
				const headExpanded = bytes.length > HEAD_EXPANDED_BYTES ? bytes.subarray(0, HEAD_EXPANDED_BYTES) : bytes;
				parsedHead = parseMdoHeader4K(headExpanded.toString('utf8'), item.mdType, item.dirName);
			}
			header = parsedHead;
			if (header.mdType === 'Subsystem') {
				subsystemContent = extractSubsystemContents(bytes.toString('utf8'));
			}
		}
	}

	const resolvedHeader = header ?? {
		mdType: item.mdType,
		uuid: '',
		name: item.dirName,
		synonym: '',
		rootClosed: false,
		stoppedOnCollection: false,
		openTargetTag: '',
		seenName: false,
		seenSynonym: false,
	};

	return {
		id: item.id,
		mdType: resolvedHeader.mdType,
		name: resolvedHeader.name,
		uuid: resolvedHeader.uuid,
		...(resolvedHeader.synonym ? { synonym: resolvedHeader.synonym } : {}),
		mdoRelPath: item.mdoRelPath,
		dirRelPath: item.dirRelPath,
		aggregateHash: aggregateHasher.digest('hex'),
		files,
		...(subsystemContent ? { subsystemContent } : {}),
	};
}

/**
 * Сканирует пакет объектов EDT с ограниченным параллелизмом (в текущем процессе или worker-потоке).
 */
export async function scanCompareObjectsInProcess(
	items: readonly CompareWorkerObjectInput[],
	concurrency = DEFAULT_COMPARE_SCAN_CONCURRENCY
): Promise<CompareWorkerObjectOutput[]> {
	if (items.length === 0) {
		return [];
	}
	const results = new Array<CompareWorkerObjectOutput>(items.length);
	let cursor = 0;
	const workerCount = Math.min(Math.max(1, concurrency), items.length);

	const runLane = async (): Promise<void> => {
		while (true) {
			const idx = cursor;
			cursor += 1;
			if (idx >= items.length) {
				return;
			}
			results[idx] = await scanSingleCompareObject(items[idx]);
		}
	};

	await Promise.all(Array.from({ length: workerCount }, () => runLane()));
	return results;
}

if (!isMainThread && parentPort) {
	const port = parentPort;
	port.on('message', (req: CompareWorkerRequest) => {
		void scanCompareObjectsInProcess(req.items, req.concurrency ?? DEFAULT_COMPARE_SCAN_CONCURRENCY)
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
