/**
 * Экспорт ER-диаграммы (SVG / Mermaid / Draw.io) и якорение концов связи через boxExit.
 * Запуск: npm run compile && node --test out/test/metadata/erExport.node.js
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boxExit, type ErExportRequest, type ErScope, type ErSubgraph } from '../../features/metadata/erModel';
import { exportDrawio, exportMermaid, exportSvg } from '../../features/metadata/erExporters';

describe('ER: концы связи в экспорте SVG', () => {
	const box = { x: 0, y: 0, width: 100, height: 40 };

	test('связь выходит из узла на его краю, а не из центра', () => {
		// Стрелка в центре цели пряталась под прямоугольником узла
		assert.deepEqual(boxExit(box, { x: 300, y: 20 }), { x: 100, y: 20 });
		assert.deepEqual(boxExit(box, { x: 50, y: -100 }), { x: 50, y: 0 });
	});

	test('наклонная связь упирается в ближний край', () => {
		const point = boxExit(box, { x: 150, y: 70 });

		assert.equal(point.y, 40);
		assert.ok(point.x > 50 && point.x < 100, String(point.x));
	});

	test('точка внутри узла и совпадающий центр не выносят конец за узел', () => {
		assert.deepEqual(boxExit(box, { x: 60, y: 22 }), { x: 60, y: 22 });
		assert.deepEqual(boxExit(box, { x: 50, y: 20 }), { x: 50, y: 20 });
	});

	test('exportSvg, exportMermaid и exportDrawio формируют корректный вывод в Pure-Node', () => {
		const subgraph: ErSubgraph = {
			nodes: [
				{
					key: 'Document.Заказ',
					objectType: 'Document',
					name: 'Заказ',
					synonym: 'Заказ клиента',
					sourceId: 'main',
					relativePath: 'src/Documents/Заказ/Заказ.mdo',
					subsystemKeys: [],
					partial: false,
				},
				{
					key: 'Catalog.Контрагенты',
					objectType: 'Catalog',
					name: 'Контрагенты',
					synonym: 'Контрагенты',
					sourceId: 'main',
					relativePath: 'src/Catalogs/Контрагенты/Контрагенты.mdo',
					subsystemKeys: [],
					partial: false,
				},
			],
			edges: [
				{
					sourceKey: 'Document.Заказ',
					targetKey: 'Catalog.Контрагенты',
					kind: 'typeComposite',
					cardinality: 'N:1',
					via: ['attributes.Контрагент.type[0]'],
				},
			],
		};
		const scope: ErScope = {
			kind: 'selection',
			label: 'Заказ',
			seeds: ['Document.Заказ'],
			hops: 1,
			objectTypes: [],
			relationKinds: null,
		};
		const req: ErExportRequest = { subgraph, scope, generatedAtIso: '2026-01-01T00:00:00.000Z' };

		const svgRes = exportSvg(req);
		assert.equal(svgRes.fileExtension, 'svg');
		const svg = String(svgRes.content);
		assert.ok(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
		assert.ok(svg.includes('<svg '));
		assert.ok(svg.includes('<marker id="arrow"'));
		assert.ok(svg.includes('marker-end="url(#arrow)"'));
		assert.ok(svg.includes('</svg>'));

		const mdRes = exportMermaid(req);
		assert.equal(mdRes.fileExtension, 'md');
		assert.ok(String(mdRes.content).includes('flowchart LR'));

		const drawioRes = exportDrawio(req);
		assert.equal(drawioRes.fileExtension, 'drawio');
		assert.ok(String(drawioRes.content).includes('<mxfile host="1c-agy-tools">'));
	});
});
