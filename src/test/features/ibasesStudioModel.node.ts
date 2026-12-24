import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	buildIbasesStudioSnapshot,
	classifyInfobaseKind,
	extractServerTarget,
} from '../../features/ibases/ibasesStudioModel';
import type { InfobaseLinkEntry } from '../../shared/infobaseLinksContract';
import type { InfobaseEntryWithOrigin } from '../../shared/runtime/platformLocator';

const ENTRIES: InfobaseEntryWithOrigin[] = [
	{
		name: 'DEMOAI27',
		connect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
		folder: '/KDR',
		orderInList: 1,
		orderInTree: 1,
		sourceFile: 'ibases.v8i',
		readOnly: false,
	},
	{
		name: 'ERP-PROD',
		connect: 'Srvr="srv-prod:1641";Ref="ERP";',
		folder: '/PROD',
		orderInList: 2,
		orderInTree: 2,
		sourceFile: 'CommonInfoBases.v8i',
		readOnly: true,
	},
	{
		name: 'FileSandbox',
		connect: 'File="C:\\Bases\\Sandbox";',
		folder: '/',
		orderInList: 3,
		orderInTree: 3,
		sourceFile: 'ibases.v8i',
		readOnly: false,
	},
	{
		name: 'WebPortal',
		connect: 'ws="https://example.local/erp";',
		folder: '/',
		orderInList: 4,
		orderInTree: 4,
		sourceFile: 'ibases.v8i',
		readOnly: false,
	},
];

const LINKS: InfobaseLinkEntry[] = [
	{
		id: 'lnk-demo',
		name: 'DEMOAI27',
		connect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
		source: 'env',
		pinned: true,
		isDefault: true,
		ibUser: 'admin',
	},
	{
		id: 'lnk-file',
		name: 'FileSandbox',
		connect: 'File="C:\\Bases\\Sandbox";',
		source: 'manual',
		pinned: true,
		isDefault: false,
	},
];

test('classifyInfobaseKind и extractServerTarget: различает server/file/web и извлекает хост/базу', () => {
	assert.equal(classifyInfobaseKind('Srvr="127.0.0.1";Ref="DEMOAI27";'), 'server');
	assert.equal(classifyInfobaseKind('File="C:\\Bases\\Db";'), 'file');
	assert.equal(classifyInfobaseKind('ws="https://example.local/erp";'), 'web');
	assert.deepEqual(extractServerTarget('Srvr="srv-prod:1641";Ref="ERP";'), {
		serverHost: 'srv-prod',
		infobaseRef: 'ERP',
	});
});

test('buildIbasesStudioSnapshot: сортировка pinned/default, счётчики и дерево папок', () => {
	const snap = buildIbasesStudioSnapshot({ entries: ENTRIES, links: LINKS });

	assert.deepEqual(snap.counts, {
		all: 4,
		pinned: 2,
		server: 2,
		file: 1,
	});
	// isDefault идёт первым среди pinned
	assert.equal(snap.pinned[0].name, 'DEMOAI27');
	assert.equal(snap.pinned[0].isDefault, true);
	assert.equal(snap.pinned[0].serverHost, '127.0.0.1');
	assert.equal(snap.pinned[1].name, 'FileSandbox');

	const folders = snap.tree.filter((n) => n.type === 'folder');
	assert.deepEqual(
		folders.map((f) => f.name).sort(),
		['KDR', 'PROD']
	);
	assert.equal(folders.find((f) => f.name === 'KDR')?.count, 1);
});

test('buildIbasesStudioSnapshot: фильтрация по чипам и поисковой строке', () => {
	const onlyServer = buildIbasesStudioSnapshot({
		entries: ENTRIES,
		links: LINKS,
		activeChip: 'server',
	});
	assert.deepEqual(
		onlyServer.flatFiltered.map((r) => r.name),
		['DEMOAI27', 'ERP-PROD']
	);

	const onlyFile = buildIbasesStudioSnapshot({
		entries: ENTRIES,
		links: LINKS,
		activeChip: 'file',
	});
	assert.deepEqual(
		onlyFile.flatFiltered.map((r) => r.name),
		['FileSandbox']
	);

	const onlyPinned = buildIbasesStudioSnapshot({
		entries: ENTRIES,
		links: LINKS,
		activeChip: 'pinned',
	});
	assert.deepEqual(
		onlyPinned.flatFiltered.map((r) => r.name),
		['DEMOAI27', 'FileSandbox']
	);

	const search = buildIbasesStudioSnapshot({
		entries: ENTRIES,
		links: LINKS,
		filterText: 'srv-prod',
	});
	assert.deepEqual(
		search.flatFiltered.map((r) => r.name),
		['ERP-PROD']
	);
});
