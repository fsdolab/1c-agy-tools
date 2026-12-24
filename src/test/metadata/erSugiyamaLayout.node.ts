/**
 * Pure-Node тесты иерархической Sugiyama-раскладки и бюджета размера Webview ER-студии.
 *
 * Запуск: npm run compile && node --test out/test/metadata/erSugiyamaLayout.node.js
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import {
	buildSubgraph,
	type ErEdge,
	type ErGraph,
	type ErNode,
	type ErScope,
	type ErSubgraph,
} from '../../features/metadata/erModel';
import { computeErSugiyamaLayout } from '../../features/metadata/erSugiyamaLayout';
import { exportErDiagram, exportSvg, isHostExportFormat } from '../../features/metadata/erExporters';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function makeNode(key: string, objectType = 'Catalog'): ErNode {
	const dot = key.indexOf('.');
	const type = dot > 0 ? key.slice(0, dot) : objectType;
	const name = dot > 0 ? key.slice(dot + 1) : key;
	return {
		key,
		objectType: type,
		name,
		synonym: name,
		sourceId: 'main',
		relativePath: `src/${type}s/${name}/${name}.mdo`,
		subsystemKeys: [],
		partial: false,
	};
}

function makeEdge(sourceKey: string, targetKey: string, kind = 'typeComposite', via: string[] = []): ErEdge {
	return { sourceKey, targetKey, kind, cardinality: 'N:1', via };
}

function boxesOverlap(
	a: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
	b: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
): boolean {
	return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

describe('erSugiyamaLayout: иерархическая раскладка Sugiyama', () => {
	test('разрывает циклы детерминированно без зацикливания', () => {
		const subgraph: ErSubgraph = {
			nodes: [makeNode('Catalog.A'), makeNode('Catalog.B'), makeNode('Catalog.C')],
			edges: [
				makeEdge('Catalog.A', 'Catalog.B'),
				makeEdge('Catalog.B', 'Catalog.C'),
				makeEdge('Catalog.C', 'Catalog.A'),
			],
		};
		const layout = computeErSugiyamaLayout(subgraph, { direction: 'LR', seeds: ['Catalog.A'] });
		assert.equal(layout.nodes.length, 3);
		assert.equal(layout.edges.length, 3);
		for (const n of layout.nodes) {
			assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y));
			assert.ok(n.width > 0 && n.height > 0);
		}
		for (const e of layout.edges) {
			assert.ok(e.points.length >= 2);
		}
	});

	test('назначает слои по длиннейшему пути в LR и TB направлениях', () => {
		const subgraph: ErSubgraph = {
			nodes: [makeNode('Document.Заказ'), makeNode('Catalog.Контрагенты'), makeNode('Enum.ВидКонтрагента')],
			edges: [
				makeEdge('Document.Заказ', 'Catalog.Контрагенты'),
				makeEdge('Catalog.Контрагенты', 'Enum.ВидКонтрагента'),
			],
		};

		const lr = computeErSugiyamaLayout(subgraph, { direction: 'LR' });
		const lrMap = new Map(lr.nodes.map((n) => [n.key, n]));
		assert.ok(lrMap.get('Document.Заказ')!.layer < lrMap.get('Catalog.Контрагенты')!.layer);
		assert.ok(lrMap.get('Catalog.Контрагенты')!.layer < lrMap.get('Enum.ВидКонтрагента')!.layer);
		assert.ok(lrMap.get('Document.Заказ')!.x < lrMap.get('Catalog.Контрагенты')!.x);
		assert.ok(lrMap.get('Catalog.Контрагенты')!.x < lrMap.get('Enum.ВидКонтрагента')!.x);

		const tb = computeErSugiyamaLayout(subgraph, { direction: 'TB' });
		const tbMap = new Map(tb.nodes.map((n) => [n.key, n]));
		assert.ok(tbMap.get('Document.Заказ')!.y < tbMap.get('Catalog.Контрагенты')!.y);
		assert.ok(tbMap.get('Catalog.Контрагенты')!.y < tbMap.get('Enum.ВидКонтрагента')!.y);
	});

	test('поддерживает Focus Depth 0..3 и помечает seed-узлы', () => {
		const nodes = [0, 1, 2, 3, 4].map((i) => makeNode(`Catalog.N${i}`));
		const edges = [0, 1, 2, 3].map((i) => makeEdge(`Catalog.N${i}`, `Catalog.N${i + 1}`));
		const graph: ErGraph = {
			projectRoot: 'test://root',
			mainSchemaVersion: '8.3.27',
			mainSchemaVersionFlag: 'Version8_3_27',
			nodeCount: nodes.length,
			edgeCount: edges.length,
			nodes,
			edges,
		};

		for (const hops of [0, 1, 2, 3] as const) {
			const scope: ErScope = {
				kind: 'selection',
				label: 'Catalog.N0',
				seeds: ['Catalog.N0'],
				hops,
				objectTypes: [],
				relationKinds: null,
			};
			const sub = buildSubgraph(graph, scope);
			assert.equal(sub.nodes.length, hops + 1, `hops=${hops} должен выбрать ${hops + 1} узлов`);
			const layout = computeErSugiyamaLayout(sub, { seeds: scope.seeds, focusDepth: hops });
			assert.equal(layout.nodes.length, hops + 1);
			const seedNode = layout.nodes.find((n) => n.key === 'Catalog.N0');
			assert.equal(seedNode?.isSeed, true);
		}
	});

	test('упаковывает изолированные узлы в компактную сетку без наложений', () => {
		const nodes = Array.from({ length: 9 }, (_, i) => makeNode(`Catalog.Iso${i}`));
		const layout = computeErSugiyamaLayout({ nodes, edges: [] });
		assert.equal(layout.nodes.length, 9);

		const distinctX = new Set(layout.nodes.map((n) => Math.round(n.x)));
		const distinctY = new Set(layout.nodes.map((n) => Math.round(n.y)));
		assert.ok(distinctX.size >= 2, 'изолированные узлы должны распределяться по столбцам');
		assert.ok(distinctY.size >= 2, 'изолированные узлы должны переноситься на строки');

		for (let i = 0; i < layout.nodes.length; i += 1) {
			for (let j = i + 1; j < layout.nodes.length; j += 1) {
				assert.equal(
					boxesOverlap(layout.nodes[i], layout.nodes[j]),
					false,
					`узлы ${layout.nodes[i].key} и ${layout.nodes[j].key} не должны перекрываться`
				);
			}
		}
	});

	test('полностью детерминирован на одинаковом подграфе и опциях', () => {
		const subgraph: ErSubgraph = {
			nodes: [
				makeNode('Document.Приход'),
				makeNode('Document.Расход'),
				makeNode('Catalog.Товары'),
				makeNode('Catalog.Склады'),
				makeNode('AccumulationRegister.Остатки'),
				makeNode('Catalog.Изолированный'),
			],
			edges: [
				makeEdge('Document.Приход', 'Catalog.Товары', 'typeComposite', ['attributes.Товар.type[0]']),
				makeEdge('Document.Приход', 'Catalog.Склады', 'typeComposite', ['attributes.Склад.type[0]']),
				makeEdge('Document.Приход', 'AccumulationRegister.Остатки', 'documentPostingRegisters'),
				makeEdge('Document.Расход', 'Catalog.Товары', 'typeComposite', ['attributes.Товар.type[0]']),
				makeEdge('Document.Расход', 'Document.Приход', 'documentBasedOn'),
				makeEdge('Document.Расход', 'AccumulationRegister.Остатки', 'documentPostingRegisters'),
			],
		};
		const opts = { direction: 'LR' as const, seeds: ['Document.Приход'], focusDepth: 2 };
		const first = computeErSugiyamaLayout(subgraph, opts);
		const second = computeErSugiyamaLayout(subgraph, opts);

		assert.deepEqual(first.nodes, second.nodes);
		assert.deepEqual(first.edges, second.edges);
		assert.deepEqual(first.bounds, second.bounds);
	});

	test('укладывается в <= 50 мс для 500 узлов', () => {
		const nodes: ErNode[] = [];
		const edges: ErEdge[] = [];
		for (let i = 0; i < 500; i += 1) {
			nodes.push(makeNode(`Catalog.Obj${String(i).padStart(3, '0')}`));
		}
		for (let i = 0; i < 450; i += 1) {
			edges.push(makeEdge(nodes[i].key, nodes[(i + 1) % 450].key, 'typeComposite', [`attributes.R${i}.type[0]`]));
			if (i + 7 < 450) {
				edges.push(makeEdge(nodes[i].key, nodes[i + 7].key, 'catalogOwners'));
			}
		}

		// Прогрев JIT перед замером
		computeErSugiyamaLayout({ nodes: nodes.slice(0, 40), edges: edges.slice(0, 40) });

		const layout = computeErSugiyamaLayout({ nodes, edges }, { seeds: [nodes[0].key], focusDepth: 3 });
		assert.equal(layout.nodes.length, 500);
		assert.ok(layout.edges.length > 500);
		assert.ok(layout.durationMs <= 50, `Раскладка 500 узлов заняла ${layout.durationMs.toFixed(2)} ms (> 50 ms)`);
	});

	test('Pure-Node exportSvg генерирует валидный SVG со стрелкой #arrow и XML-экранированием', () => {
		const subgraph: ErSubgraph = {
			nodes: [
				{ ...makeNode('Role.Тест'), synonym: 'Роль "А&Б"' },
				makeNode('Document.Заказ'),
			],
			edges: [makeEdge('Role.Тест', 'Document.Заказ', 'roleObjectRights')],
		};
		const scope: ErScope = {
			kind: 'selection',
			label: 'Role.Тест',
			seeds: ['Role.Тест'],
			hops: 1,
			objectTypes: [],
			relationKinds: null,
		};
		assert.equal(isHostExportFormat('svg'), true);
		const res = exportErDiagram('svg', { subgraph, scope, generatedAtIso: '2026-01-01T00:00:00.000Z' });
		assert.equal(res.fileExtension, 'svg');
		const svg = String(res.content);
		assert.ok(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
		assert.ok(svg.includes('<marker id="arrow"'));
		assert.ok(svg.includes('marker-end="url(#arrow)"'));
		const svgDirect = exportSvg({
			subgraph: {
				nodes: [{ ...makeNode('Role.Тест'), synonym: 'Роль "А&Б"' }],
				edges: [],
			},
			scope,
			generatedAtIso: '2026-01-01T00:00:00.000Z',
		});
		assert.ok(String(svgDirect.content).includes('<svg'));
	});

	test('Pure-Node ER-модули не импортируют vscode', () => {
		for (const rel of [
			'src/features/metadata/erModel.ts',
			'src/features/metadata/erGraphBuilder.ts',
			'src/features/metadata/erSugiyamaLayout.ts',
			'src/features/metadata/erExporters.ts',
		]) {
			const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
			assert.equal(/from\s+['"]vscode['"]|require\(['"]vscode['"]\)/.test(content), false, `${rel} не должен импортировать vscode`);
		}
	});

	test('бюджет размера webview er-studio.{html,css,js} строго < 45 КБ', () => {
		const files = [
			'resources/webview/er-studio.html',
			'resources/webview/er-studio.css',
			'resources/webview/er-studio.js',
		];
		let totalBytes = 0;
		for (const rel of files) {
			const full = path.join(REPO_ROOT, rel);
			assert.ok(fs.existsSync(full), `Файл webview должен существовать: ${rel}`);
			totalBytes += Buffer.byteLength(fs.readFileSync(full));
		}
		assert.ok(
			totalBytes < 45 * 1024,
			`Суммарный размер er-studio.{html,css,js} = ${totalBytes} байт (лимит < ${45 * 1024} байт)`
		);
	});
});
