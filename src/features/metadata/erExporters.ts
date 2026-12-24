/**
 * Экспортёры ER-диаграммы: Mermaid, Draw.io (.drawio) и Pure-Node XML-safe SVG
 * (0 импортов `vscode`, 0 Cytoscape/DOM).
 *
 * @module metadata/erExporters
 */

import {
	buildErThemePalette,
	boxExit,
	humanVia,
	OBJECT_TYPE_LABELS,
	parseColor,
	RELATION_LABELS,
	type ErEdge,
	type ErExportFormat,
	type ErExportRequest,
	type ErExportResult,
	type ErLayoutNode,
	type ErLayoutResult,
	type ErNode,
	type ErTheme,
	type Rgb,
} from './erModel';
import { computeErSugiyamaLayout } from './erSugiyamaLayout';

const MAX_VIA_PARTS = 3;
const DRAWIO_NODE_WIDTH = 200;
const DRAWIO_NODE_HEIGHT = 60;
const DRAWIO_MARGIN_X = 40;
const DRAWIO_MARGIN_TOP = 200;
const SVG_PADDING = 40;

const HOST_FORMATS: ReadonlySet<ErExportFormat> = new Set(['mermaid', 'drawio', 'svg']);
const WEBVIEW_FORMATS: ReadonlySet<ErExportFormat> = new Set(['png']);

function escapeXml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&apos;');
}

function escapeMermaidText(value: string): string {
	return value.replaceAll('"', '#quot;');
}

function exportEdgeLabel(edge: ErEdge): string {
	const rel = RELATION_LABELS[edge.kind] ?? edge.kind;
	const viaParts: string[] = [];
	for (const v of edge.via) {
		const h = humanVia(v);
		if (h && !viaParts.includes(h)) {
			viaParts.push(h);
		}
	}
	if (viaParts.length === 0) {
		return rel;
	}
	const head = viaParts.slice(0, MAX_VIA_PARTS).join(', ');
	const more = viaParts.length > MAX_VIA_PARTS ? ', …' : '';
	return `${rel}: ${head}${more}`;
}

function mermaidNodeLabel(node: ErNode): string {
	const type = OBJECT_TYPE_LABELS[node.objectType] ?? node.objectType;
	const syn = node.synonym && node.synonym !== node.name ? `«${node.synonym}»` : null;
	return syn ? `${type} • ${syn}` : `${type} • ${node.name}`;
}

function drawioNodeLabel(node: ErNode): string {
	const type = OBJECT_TYPE_LABELS[node.objectType] ?? node.objectType;
	const syn = node.synonym && node.synonym !== node.name ? `«${node.synonym}»` : '';
	return syn ? `${type}\n${node.name}\n${syn}` : `${type}\n${node.name}`;
}

// ── Mermaid ──────────────────────────────────────────────────────────────────

export function exportMermaid(request: ErExportRequest): ErExportResult {
	const { subgraph, scope, generatedAtIso } = request;
	const idOf = new Map(subgraph.nodes.map((n, i) => [n.key, `n${i}`]));

	const lines: string[] = [];
	lines.push('# ER-диаграмма');
	lines.push('');
	lines.push(`- Схема: ${scope.label || scope.kind}`);
	lines.push(`- Объектов: ${subgraph.nodes.length}, связей: ${subgraph.edges.length}`);
	if (scope.relationKinds !== null && scope.relationKinds.length > 0) {
		lines.push(`- Фильтр связей: ${scope.relationKinds.map((k) => RELATION_LABELS[k] ?? k).join(', ')}`);
	}
	lines.push(`- Сформировано: ${generatedAtIso}`);
	lines.push('');
	lines.push('```mermaid');
	lines.push('flowchart LR');

	for (const node of subgraph.nodes) {
		const id = idOf.get(node.key) ?? 'n_x';
		const text = escapeMermaidText(mermaidNodeLabel(node));
		lines.push(`  ${id}["${text}"]`);
	}

	for (const edge of subgraph.edges) {
		const srcId = idOf.get(edge.sourceKey);
		const tgtId = idOf.get(edge.targetKey);
		if (!srcId || !tgtId) {
			continue;
		}
		const label = escapeMermaidText(exportEdgeLabel(edge));
		lines.push(`  ${srcId} -->|"${label}"| ${tgtId}`);
	}

	lines.push('```');
	lines.push('');

	return {
		fileExtension: 'md',
		content: lines.join('\n'),
	};
}

// ── Draw.io (.drawio) ────────────────────────────────────────────────────────

interface DrawioNodeColors {
	readonly fill: string;
	readonly stroke: string;
}

const DRAWIO_TYPE_COLORS: Readonly<Record<string, DrawioNodeColors>> = {
	Catalog: { fill: '#dae8fc', stroke: '#6c8ebf' },
	Document: { fill: '#f8cecc', stroke: '#b85450' },
	InformationRegister: { fill: '#d5e8d4', stroke: '#82b366' },
	AccumulationRegister: { fill: '#d5e8d4', stroke: '#82b366' },
	AccountingRegister: { fill: '#d5e8d4', stroke: '#82b366' },
	CalculationRegister: { fill: '#d5e8d4', stroke: '#82b366' },
	Enum: { fill: '#fff2cc', stroke: '#d6b656' },
	ChartOfCharacteristicTypes: { fill: '#e1d5e7', stroke: '#9673a6' },
	ChartOfAccounts: { fill: '#e1d5e7', stroke: '#9673a6' },
	ChartOfCalculationTypes: { fill: '#e1d5e7', stroke: '#9673a6' },
	ExchangePlan: { fill: '#dae8fc', stroke: '#4abfbf' },
	FilterCriterion: { fill: '#ffe6cc', stroke: '#d79b00' },
	FunctionalOption: { fill: '#e1d5e7', stroke: '#9673a6' },
	FunctionalOptionsParameter: { fill: '#e1d5e7', stroke: '#9673a6' },
	Sequence: { fill: '#ffe6cc', stroke: '#d79b00' },
	DocumentJournal: { fill: '#ffe6cc', stroke: '#d79b00' },
	Role: { fill: '#fff2cc', stroke: '#c5a64f' },
	CommonAttribute: { fill: '#dae8fc', stroke: '#6c8ebf' },
	Subsystem: { fill: '#f5f5f5', stroke: '#666666' },
};
const DRAWIO_DEFAULT_COLORS: DrawioNodeColors = { fill: '#f5f5f5', stroke: '#666666' };

function drawioEdgeStyle(kind: string): string {
	const dashed = kind === 'subsystemMembership' || kind === 'subsystemNesting' ? 'dashed=1;' : '';
	const color =
		kind === 'typeComposite' || kind === 'registerDimensionType' || kind === 'registerResourceType'
			? 'strokeColor=#6c8ebf;strokeWidth=2;'
			: kind === 'documentPostingRegisters'
				? 'strokeColor=#82b366;'
				: kind === 'catalogOwners'
					? 'strokeColor=#b85450;'
					: kind === 'roleObjectRights'
						? 'strokeColor=#c5a64f;'
						: kind === 'functionalOptionAffected' || kind === 'functionalOptionLocation' || kind === 'fopUseBinding'
							? 'strokeColor=#9673a6;'
							: '';
	return `endArrow=classic;html=1;rounded=0;${dashed}${color}`;
}

export function exportDrawio(request: ErExportRequest): ErExportResult {
	const { subgraph, scope, generatedAtIso } = request;
	const idOf = new Map(subgraph.nodes.map((n, i) => [n.key, `n${i}`]));
	const layout = computeErSugiyamaLayout(subgraph, {
		direction: 'LR',
		seeds: scope.seeds,
		focusDepth: scope.hops,
		nodeWidth: DRAWIO_NODE_WIDTH,
		nodeHeight: DRAWIO_NODE_HEIGHT,
		layerGap: 60,
		nodeGap: 40,
	});
	const posByKey = new Map(layout.nodes.map((ln) => [ln.key, ln]));
	const offsetX = -layout.bounds.minX + DRAWIO_MARGIN_X;
	const offsetY = -layout.bounds.minY + DRAWIO_MARGIN_TOP;

	const lines: string[] = [];
	lines.push('<?xml version="1.0" encoding="UTF-8"?>');
	lines.push('<mxfile host="1c-agy-tools">');
	lines.push(`  <diagram name="${escapeXml(scope.label || scope.kind)}">`);
	lines.push(`    <!-- generated: ${escapeXml(generatedAtIso)} -->`);
	lines.push(
		'    <mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1654" pageHeight="1169" math="0" shadow="0">'
	);
	lines.push('      <root>');
	lines.push('        <mxCell id="0" />');
	lines.push('        <mxCell id="1" parent="0" />');

	subgraph.nodes.forEach((node, index) => {
		const id = idOf.get(node.key) ?? `n${index}`;
		const ln = posByKey.get(node.key);
		const x = Math.round((ln?.x ?? index * (DRAWIO_NODE_WIDTH + 40)) + offsetX);
		const y = Math.round((ln?.y ?? 0) + offsetY);
		const label = escapeXml(drawioNodeLabel(node));
		const { fill, stroke } = DRAWIO_TYPE_COLORS[node.objectType] ?? DRAWIO_DEFAULT_COLORS;
		const fontStyle = node.objectType === 'Subsystem' ? 'fontStyle=2;' : '';
		lines.push(
			`        <mxCell id="${id}" value="${label}" style="rounded=1;whiteSpace=wrap;html=1;fillColor=${fill};strokeColor=${stroke};${fontStyle}" vertex="1" parent="1">`
		);
		lines.push(
			`          <mxGeometry x="${x}" y="${y}" width="${DRAWIO_NODE_WIDTH}" height="${DRAWIO_NODE_HEIGHT}" as="geometry" />`
		);
		lines.push('        </mxCell>');
	});

	subgraph.edges.forEach((edge, index) => {
		const source = idOf.get(edge.sourceKey);
		const target = idOf.get(edge.targetKey);
		if (!source || !target) {
			return;
		}
		const label = escapeXml(exportEdgeLabel(edge));
		lines.push(
			`        <mxCell id="e${index}" style="${drawioEdgeStyle(edge.kind)}" edge="1" parent="1" source="${source}" target="${target}" value="${label}">`
		);
		lines.push('          <mxGeometry relative="1" as="geometry" />');
		lines.push('        </mxCell>');
	});

	lines.push('      </root>');
	lines.push('    </mxGraphModel>');
	lines.push('  </diagram>');
	lines.push('</mxfile>');

	return {
		fileExtension: 'drawio',
		content: lines.join('\n'),
	};
}

// ── Pure-Node XML-safe SVG ───────────────────────────────────────────────────

function fallbackRgb(hex: string): Rgb {
	return parseColor(hex) ?? { r: 31, g: 31, b: 31, a: 1 };
}

function defaultSvgTheme(): ErTheme {
	return {
		kind: 'dark',
		background: fallbackRgb('#1f1f1f'),
		foreground: fallbackRgb('#cccccc'),
		muted: fallbackRgb('#9d9d9d'),
		seed: fallbackRgb('#cca700'),
		selected: fallbackRgb('#d18616'),
		fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
	};
}

function dashArrayAttr(lineStyle: 'solid' | 'dashed' | 'dotted'): string {
	if (lineStyle === 'dashed') {
		return ' stroke-dasharray="6,4"';
	}
	if (lineStyle === 'dotted') {
		return ' stroke-dasharray="2,3"';
	}
	return '';
}

export function exportSvg(
	request: ErExportRequest,
	layout?: ErLayoutResult,
	theme?: ErTheme
): ErExportResult {
	const showVia = request.scope.kind === 'object' || request.scope.kind === 'selection';
	const resolvedLayout =
		layout ??
		computeErSugiyamaLayout(request.subgraph, {
			direction: 'LR',
			seeds: request.scope.seeds,
			focusDepth: request.scope.hops,
			labelOptions: { showType: true, showName: true, showSynonym: false },
			showVia,
		});
	const palette = buildErThemePalette(theme ?? defaultSvgTheme());
	const nodeMetaByKey = new Map<string, ErNode>(request.subgraph.nodes.map((n) => [n.key, n]));
	const layoutNodeByKey = new Map<string, ErLayoutNode>(resolvedLayout.nodes.map((n) => [n.key, n]));

	const width = Math.max(120, Math.ceil(resolvedLayout.bounds.width + SVG_PADDING * 2));
	const height = Math.max(80, Math.ceil(resolvedLayout.bounds.height + SVG_PADDING * 2));
	const offsetX = -resolvedLayout.bounds.minX + SVG_PADDING;
	const offsetY = -resolvedLayout.bounds.minY + SVG_PADDING;

	const lines: string[] = [];
	lines.push('<?xml version="1.0" encoding="UTF-8"?>');
	lines.push(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="${escapeXml(palette.fontFamily)}" font-size="11">`
	);
	lines.push('  <defs>');
	lines.push(
		'    <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">'
	);
	lines.push(`      <path d="M0,0 L10,5 L0,10 Z" fill="${escapeXml(palette.neutralLine)}" />`);
	lines.push('    </marker>');
	lines.push('  </defs>');
	lines.push(`  <rect width="100%" height="100%" fill="${escapeXml(palette.background)}" />`);

	for (const edge of resolvedLayout.edges) {
		const srcNode = layoutNodeByKey.get(edge.sourceKey);
		const tgtNode = layoutNodeByKey.get(edge.targetKey);
		if (!srcNode || !tgtNode) {
			continue;
		}
		let pts = edge.points;
		if (pts.length < 2) {
			const srcCenter = { x: srcNode.x + srcNode.width / 2, y: srcNode.y + srcNode.height / 2 };
			const tgtCenter = { x: tgtNode.x + tgtNode.width / 2, y: tgtNode.y + tgtNode.height / 2 };
			pts = [boxExit(srcNode, tgtCenter), boxExit(tgtNode, srcCenter)];
		}
		const pathD = pts
			.map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${(pt.x + offsetX).toFixed(1)},${(pt.y + offsetY).toFixed(1)}`)
			.join(' ');
		const edgeStyle = palette.edgeByKind[edge.kind];
		const stroke = edgeStyle?.line ?? palette.neutralLine;
		const strokeWidth = edgeStyle?.width ?? 1.5;
		const dashAttr = dashArrayAttr(edgeStyle?.lineStyle ?? 'solid');
		lines.push(
			`  <path d="${pathD}" fill="none" stroke="${escapeXml(stroke)}" stroke-width="${strokeWidth}"${dashAttr} marker-end="url(#arrow)" />`
		);
		const firstLine = edge.label.split('\n')[0]?.trim() ?? '';
		if (firstLine) {
			const lp = edge.labelPos ?? {
				x: (pts[0].x + pts[pts.length - 1].x) / 2,
				y: (pts[0].y + pts[pts.length - 1].y) / 2,
			};
			lines.push(
				`  <text x="${(lp.x + offsetX).toFixed(1)}" y="${(lp.y + offsetY - 4).toFixed(1)}" fill="${escapeXml(palette.muted)}" font-size="9" text-anchor="middle">${escapeXml(firstLine)}</text>`
			);
		}
	}

	for (const ln of resolvedLayout.nodes) {
		const meta = nodeMetaByKey.get(ln.key);
		const typeKey = (meta?.objectType ?? '').toLowerCase();
		const colors = palette.nodeByType[typeKey] ?? palette.defaultNode;
		const border = ln.isSeed ? palette.seedBorder : colors.border;
		const strokeWidth = ln.isSeed ? (palette.highContrast ? 3 : 2) : (palette.highContrast ? 2 : 1);
		const isDashed = !ln.isSeed && (Boolean(meta?.partial) || typeKey === 'subsystem');
		const dash = isDashed ? ' stroke-dasharray="5,3"' : '';
		const x = (ln.x + offsetX).toFixed(1);
		const y = (ln.y + offsetY).toFixed(1);
		const w = ln.width.toFixed(1);
		const h = ln.height.toFixed(1);
		lines.push(
			`  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" ry="6" fill="${escapeXml(colors.fill)}" stroke="${escapeXml(border)}" stroke-width="${strokeWidth}"${dash} />`
		);

		const textLines = ln.label.split('\n');
		const cx = (ln.x + offsetX + ln.width / 2).toFixed(1);
		const lineHeight = 14;
		const totalTextH = textLines.length * lineHeight;
		const startY = ln.y + offsetY + ln.height / 2 - totalTextH / 2 + lineHeight - 3;
		const fontStyle = typeKey === 'subsystem' ? ' font-style="italic"' : '';
		textLines.forEach((lineText, idx) => {
			const ly = (startY + idx * lineHeight).toFixed(1);
			lines.push(
				`  <text x="${cx}" y="${ly}" fill="${escapeXml(colors.text)}" text-anchor="middle"${fontStyle}>${escapeXml(lineText)}</text>`
			);
		});
	}

	lines.push('</svg>');
	return {
		fileExtension: 'svg',
		content: `<?xml version="1.0" encoding="UTF-8"?>\n${lines.slice(1).join('\n')}`,
	};
}

// ── Реестр форматов ──────────────────────────────────────────────────────────

export function supportedErFormats(): readonly ErExportFormat[] {
	return ['mermaid', 'svg', 'png', 'drawio'];
}

export function isHostExportFormat(format: ErExportFormat): boolean {
	return HOST_FORMATS.has(format);
}

export function isWebviewExportFormat(format: ErExportFormat): boolean {
	return WEBVIEW_FORMATS.has(format);
}

export function exportErDiagram(
	format: ErExportFormat,
	request: ErExportRequest,
	layout?: ErLayoutResult,
	theme?: ErTheme
): ErExportResult {
	if (format === 'mermaid') {
		return exportMermaid(request);
	}
	if (format === 'drawio') {
		return exportDrawio(request);
	}
	if (format === 'svg') {
		return exportSvg(request, layout, theme);
	}
	throw new Error(`Формат ${format} экспортируется на стороне webview-canvas (png).`);
}
