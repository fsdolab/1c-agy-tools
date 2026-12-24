/**
 * Чистый высокопроизводительный иерархический алгоритм раскладки Sugiyama для ER-графа
 * (Pure-Node, 0 импортов `vscode`, 0 ELK/Cytoscape).
 *
 * Все горячие циклы работают поверх плотных целочисленных индексов (`0..N-1`) и
 * типизированных массивов (`Int32Array`, `Float64Array`, `Uint8Array`) без аллокаций
 * строковых ключей и вызовов `localeCompare` внутри циклов (`< 5 ms` для 500 узлов).
 *
 * @module metadata/erSugiyamaLayout
 */

import {
	boxExit,
	formatErEdgeLabel,
	formatErNodeLabel,
	type ErEdge,
	type ErLayoutEdge,
	type ErLayoutNode,
	type ErLayoutPoint,
	type ErLayoutResult,
	type ErNodeLabelOptions,
	type ErSubgraph,
	type NodeBox,
} from './erModel';

export interface ErLayoutOptions {
	readonly direction?: 'LR' | 'TB';
	readonly seeds?: readonly string[];
	readonly focusDepth?: number;
	readonly nodeWidth?: number;
	readonly nodeHeight?: number;
	readonly layerGap?: number;
	readonly nodeGap?: number;
	readonly labelOptions?: ErNodeLabelOptions;
	readonly showVia?: boolean;
}

const DEFAULT_LABEL_OPTS: ErNodeLabelOptions = {
	showType: false,
	showName: true,
	showSynonym: false,
};

const RU_COLLATOR = new Intl.Collator('ru');
const MAX_DUMMY_NODES = 2400;
const DUMMY_THICKNESS = 12;
const BARYCENTER_SWEEPS = 4;

function computeNodeDimensions(
	label: string,
	fixedWidth?: number,
	fixedHeight?: number
): { readonly width: number; readonly height: number } {
	let lines = 1;
	let maxLen = 0;
	let curLen = 0;
	for (let i = 0; i < label.length; i += 1) {
		if (label.charCodeAt(i) === 10) {
			if (curLen > maxLen) {
				maxLen = curLen;
			}
			curLen = 0;
			lines += 1;
		} else {
			curLen += 1;
		}
	}
	if (curLen > maxLen) {
		maxLen = curLen;
	}
	const width =
		fixedWidth !== undefined ? fixedWidth : Math.max(120, Math.min(260, Math.ceil(maxLen * 7.2 + 28)));
	const height = fixedHeight !== undefined ? fixedHeight : Math.max(44, lines * 16 + 18);
	return { width, height };
}

function computeHopDistancesInt(
	connCount: number,
	globalToConn: Int32Array,
	edgeSrc: Int32Array,
	edgeTgt: Int32Array,
	validCount: number,
	isSeed: Uint8Array
): Int32Array {
	const dist = new Int32Array(connCount);
	dist.fill(999);
	let hasAnySeed = false;
	const queue = new Int32Array(connCount);
	let head = 0;
	let tail = 0;

	const adj: number[][] = Array.from({ length: connCount }, () => []);
	for (let e = 0; e < validCount; e += 1) {
		const u = edgeSrc[e];
		const v = edgeTgt[e];
		if (u === v) {
			continue;
		}
		const cu = globalToConn[u];
		const cv = globalToConn[v];
		if (cu >= 0 && cv >= 0) {
			adj[cu].push(cv);
			adj[cv].push(cu);
		}
	}

	for (let u = 0; u < globalToConn.length; u += 1) {
		const cu = globalToConn[u];
		if (cu >= 0 && isSeed[u] === 1) {
			dist[cu] = 0;
			queue[tail++] = cu;
			hasAnySeed = true;
		}
	}
	if (!hasAnySeed) {
		return dist;
	}

	while (head < tail) {
		const cur = queue[head++];
		const nextD = dist[cur] + 1;
		const nbrs = adj[cur];
		for (let i = 0; i < nbrs.length; i += 1) {
			const nxt = nbrs[i];
			if (dist[nxt] === 999) {
				dist[nxt] = nextD;
				queue[tail++] = nxt;
			}
		}
	}
	return dist;
}

/**
 * Детерминированный жадный алгоритм Eades разрыва циклов поверх плотных индексов `0..connCount-1`.
 * Использует очереди стоков/истоков (`O(V + E)`) и не выполняет строковых операций.
 */
function greedyCycleBreakInt(
	connCount: number,
	connToGlobal: Int32Array,
	globalToConn: Int32Array,
	edgeSrc: Int32Array,
	edgeTgt: Int32Array,
	validCount: number,
	isSeed: Uint8Array,
	hopDist: Int32Array
): { readonly linearPos: Int32Array; readonly reversedEdges: Uint8Array } {
	const outAdj: number[][] = Array.from({ length: connCount }, () => []);
	const inAdj: number[][] = Array.from({ length: connCount }, () => []);
	const outDeg = new Int32Array(connCount);
	const inDeg = new Int32Array(connCount);
	const removed = new Uint8Array(connCount);

	for (let e = 0; e < validCount; e += 1) {
		const u = edgeSrc[e];
		const v = edgeTgt[e];
		if (u === v) {
			continue;
		}
		const cu = globalToConn[u];
		const cv = globalToConn[v];
		if (cu >= 0 && cv >= 0) {
			outAdj[cu].push(cv);
			inAdj[cv].push(cu);
			outDeg[cu] += 1;
			inDeg[cv] += 1;
		}
	}

	// Порядок обхода по умолчанию (ближние к seed первыми, затем по глобальному лексикографическому индексу)
	const scanOrder = Array.from({ length: connCount }, (_, i) => i);
	scanOrder.sort((a, b) => hopDist[a] - hopDist[b] || a - b);

	const sinkQueue: number[] = [];
	const sourceQueue: number[] = [];
	for (let i = 0; i < connCount; i += 1) {
		const c = scanOrder[i];
		if (outDeg[c] === 0) {
			sinkQueue.push(c);
		} else if (inDeg[c] === 0) {
			sourceQueue.push(c);
		}
	}

	const left = new Int32Array(connCount);
	const right = new Int32Array(connCount);
	let leftLen = 0;
	let rightLen = 0;
	let remaining = connCount;

	const removeNode = (u: number): void => {
		removed[u] = 1;
		remaining -= 1;
		const outs = outAdj[u];
		for (let i = 0; i < outs.length; i += 1) {
			const v = outs[i];
			if (removed[v] === 0) {
				inDeg[v] -= 1;
				if (inDeg[v] === 0 && outDeg[v] > 0) {
					sourceQueue.push(v);
				}
			}
		}
		const ins = inAdj[u];
		for (let i = 0; i < ins.length; i += 1) {
			const p = ins[i];
			if (removed[p] === 0) {
				outDeg[p] -= 1;
				if (outDeg[p] === 0) {
					sinkQueue.push(p);
				}
			}
		}
	};

	let sinkHead = 0;
	let sourceHead = 0;
	let scanCursor = 0;

	while (remaining > 0) {
		while (sinkHead < sinkQueue.length || sourceHead < sourceQueue.length) {
			while (sinkHead < sinkQueue.length) {
				const u = sinkQueue[sinkHead++];
				if (removed[u] === 0 && outDeg[u] === 0) {
					right[rightLen++] = u;
					removeNode(u);
				}
			}
			while (sourceHead < sourceQueue.length) {
				const u = sourceQueue[sourceHead++];
				if (removed[u] === 0 && inDeg[u] === 0) {
					if (outDeg[u] === 0) {
						right[rightLen++] = u;
					} else {
						left[leftLen++] = u;
					}
					removeNode(u);
				}
			}
		}
		if (remaining <= 0) {
			break;
		}
		// Пропускаем уже удалённые элементы в начале scanOrder
		while (scanCursor < connCount && removed[scanOrder[scanCursor]] === 1) {
			scanCursor += 1;
		}
		let best = -1;
		let bestScore = -Infinity;
		for (let i = scanCursor; i < connCount; i += 1) {
			const u = scanOrder[i];
			if (removed[u] === 1) {
				continue;
			}
			const score = outDeg[u] - inDeg[u] + (isSeed[connToGlobal[u]] === 1 ? 0.5 : 0);
			if (score > bestScore) {
				bestScore = score;
				best = u;
			}
		}
		if (best >= 0) {
			left[leftLen++] = best;
			removeNode(best);
		} else {
			break;
		}
	}

	const linearPos = new Int32Array(connCount);
	let pos = 0;
	for (let i = 0; i < leftLen; i += 1) {
		linearPos[left[i]] = pos++;
	}
	for (let i = rightLen - 1; i >= 0; i -= 1) {
		linearPos[right[i]] = pos++;
	}

	const reversedEdges = new Uint8Array(validCount);
	for (let e = 0; e < validCount; e += 1) {
		const u = edgeSrc[e];
		const v = edgeTgt[e];
		if (u === v) {
			continue;
		}
		const cu = globalToConn[u];
		const cv = globalToConn[v];
		if (cu >= 0 && cv >= 0 && linearPos[cu] > linearPos[cv]) {
			reversedEdges[e] = 1;
		}
	}

	return { linearPos, reversedEdges };
}

/**
 * Вычисляет иерархическую Sugiyama-раскладку для ER-подграфа.
 */
export function computeErSugiyamaLayout(subgraph: ErSubgraph, options: ErLayoutOptions = {}): ErLayoutResult {
	const t0 = performance.now();
	const direction = options.direction ?? 'LR';
	const layerGap = options.layerGap ?? 80;
	const nodeGap = options.nodeGap ?? 28;
	const labelOptions = options.labelOptions ?? DEFAULT_LABEL_OPTS;
	const showVia = options.showVia ?? true;
	const seedSet = new Set(options.seeds ?? []);

	const n = subgraph.nodes.length;
	if (n === 0) {
		return {
			nodes: [],
			edges: [],
			bounds: { minX: 0, minY: 0, width: 0, height: 0 },
			durationMs: performance.now() - t0,
		};
	}

	// Сортируем узлы один раз: индекс 0..N-1 полностью задаёт детерминированный порядок
	const sortedNodes = [...subgraph.nodes].sort((a, b) => RU_COLLATOR.compare(a.key, b.key));
	const keyToId = new Map<string, number>();
	const nodeLabels = new Array<string>(n);
	const nodeW = new Float64Array(n);
	const nodeH = new Float64Array(n);
	const isSeed = new Uint8Array(n);

	for (let i = 0; i < n; i += 1) {
		const node = sortedNodes[i];
		keyToId.set(node.key, i);
		const label = formatErNodeLabel(node, labelOptions);
		nodeLabels[i] = label;
		const dims = computeNodeDimensions(label, options.nodeWidth, options.nodeHeight);
		nodeW[i] = dims.width;
		nodeH[i] = dims.height;
		if (seedSet.has(node.key)) {
			isSeed[i] = 1;
		}
	}

	const rawEdges = subgraph.edges;
	const maxEdges = rawEdges.length;
	const validEdgeList = new Array<ErEdge>(maxEdges);
	const edgeSrc = new Int32Array(maxEdges);
	const edgeTgt = new Int32Array(maxEdges);
	const degree = new Int32Array(n);
	let validCount = 0;

	for (let i = 0; i < maxEdges; i += 1) {
		const e = rawEdges[i];
		const su = keyToId.get(e.sourceKey);
		const tv = keyToId.get(e.targetKey);
		if (su === undefined || tv === undefined) {
			continue;
		}
		validEdgeList[validCount] = e;
		edgeSrc[validCount] = su;
		edgeTgt[validCount] = tv;
		validCount += 1;
		if (su !== tv) {
			degree[su] += 1;
			degree[tv] += 1;
		}
	}

	const globalToConn = new Int32Array(n);
	globalToConn.fill(-1);
	const connToGlobalTemp = new Int32Array(n);
	const isolatedIds: number[] = [];
	let connCount = 0;

	for (let i = 0; i < n; i += 1) {
		if (degree[i] > 0) {
			globalToConn[i] = connCount;
			connToGlobalTemp[connCount] = i;
			connCount += 1;
		} else {
			isolatedIds.push(i);
		}
	}
	const connToGlobal = connToGlobalTemp.subarray(0, connCount);

	const boxX = new Float64Array(n);
	const boxY = new Float64Array(n);
	const boxLayer = new Int32Array(n);
	const boxOrder = new Int32Array(n);

	let connectedMaxLayer = -1;
	let connectedMaxY = 0;
	let connectedMinX = 0;
	let connectedMaxX = 0;

	const dummyChainPoints = new Map<number, ErLayoutPoint[]>();
	let reversedEdges: Uint8Array = new Uint8Array(validCount);

	if (connCount > 0) {
		const hopDist = computeHopDistancesInt(connCount, globalToConn, edgeSrc, edgeTgt, validCount, isSeed);
		const cycleRes = greedyCycleBreakInt(
			connCount,
			connToGlobal,
			globalToConn,
			edgeSrc,
			edgeTgt,
			validCount,
			isSeed,
			hopDist
		);
		reversedEdges = cycleRes.reversedEdges;

		// Строим дедуплицированный ациклический граф с числовым ключом пары u * connCount + v
		const dagOut: number[][] = Array.from({ length: connCount }, () => []);
		const dagInDeg = new Int32Array(connCount);
		const seenDagPairs = new Set<number>();
		const uniqueDagU: number[] = [];
		const uniqueDagV: number[] = [];

		for (let e = 0; e < validCount; e += 1) {
			const gs = edgeSrc[e];
			const gt = edgeTgt[e];
			if (gs === gt) {
				continue;
			}
			const isRev = reversedEdges[e] === 1;
			const cu = globalToConn[isRev ? gt : gs];
			const cv = globalToConn[isRev ? gs : gt];
			const pairKey = cu * connCount + cv;
			if (seenDagPairs.has(pairKey)) {
				continue;
			}
			seenDagPairs.add(pairKey);
			uniqueDagU.push(cu);
			uniqueDagV.push(cv);
			dagOut[cu].push(cv);
			dagInDeg[cv] += 1;
		}

		// Kahn + longest-path rank assignment
		const roots: number[] = [];
		for (let cu = 0; cu < connCount; cu += 1) {
			if (dagInDeg[cu] === 0) {
				roots.push(cu);
			}
		}
		roots.sort((a, b) => cycleRes.linearPos[a] - cycleRes.linearPos[b]);

		const queue = new Int32Array(connCount);
		let qHead = 0;
		let qTail = 0;
		for (let i = 0; i < roots.length; i += 1) {
			queue[qTail++] = roots[i];
		}

		const topo = new Int32Array(connCount);
		const inTopo = new Uint8Array(connCount);
		let topoLen = 0;
		while (qHead < qTail) {
			const u = queue[qHead++];
			topo[topoLen++] = u;
			inTopo[u] = 1;
			const outs = dagOut[u];
			for (let i = 0; i < outs.length; i += 1) {
				const v = outs[i];
				dagInDeg[v] -= 1;
				if (dagInDeg[v] === 0) {
					queue[qTail++] = v;
				}
			}
		}
		if (topoLen < connCount) {
			for (let cu = 0; cu < connCount; cu += 1) {
				if (inTopo[cu] === 0) {
					topo[topoLen++] = cu;
				}
			}
		}

		const layerOf = new Int32Array(connCount);
		for (let i = 0; i < topoLen; i += 1) {
			const u = topo[i];
			const nextLayer = layerOf[u] + 1;
			const outs = dagOut[u];
			for (let j = 0; j < outs.length; j += 1) {
				const v = outs[j];
				if (nextLayer > layerOf[v]) {
					layerOf[v] = nextLayer;
				}
			}
		}

		// Уплотняем слои при наличии слэка
		for (let i = topoLen - 1; i >= 0; i -= 1) {
			const u = topo[i];
			const outs = dagOut[u];
			if (outs.length === 0) {
				continue;
			}
			let minChildLayer = 0x7fffffff;
			for (let j = 0; j < outs.length; j += 1) {
				const lv = layerOf[outs[j]];
				if (lv < minChildLayer) {
					minChildLayer = lv;
				}
			}
			if (minChildLayer < 0x7fffffff && minChildLayer - 1 > layerOf[u]) {
				layerOf[u] = minChildLayer - 1;
			}
		}

		// Нормализуем слои к плотному диапазону 0..maxLayer
		let rawMaxLayer = 0;
		for (let cu = 0; cu < connCount; cu += 1) {
			if (layerOf[cu] > rawMaxLayer) {
				rawMaxLayer = layerOf[cu];
			}
		}
		const layerUsed = new Uint8Array(rawMaxLayer + 1);
		for (let cu = 0; cu < connCount; cu += 1) {
			layerUsed[layerOf[cu]] = 1;
		}
		const layerRemap = new Int32Array(rawMaxLayer + 1);
		let denseLayers = 0;
		for (let l = 0; l <= rawMaxLayer; l += 1) {
			if (layerUsed[l] === 1) {
				layerRemap[l] = denseLayers++;
			}
		}
		for (let cu = 0; cu < connCount; cu += 1) {
			layerOf[cu] = layerRemap[layerOf[cu]];
		}
		const maxLayer = Math.max(0, denseLayers - 1);
		connectedMaxLayer = maxLayer;

		// Предварительно считаем количество dummy-узлов
		const maxTotalVertices = connCount + MAX_DUMMY_NODES;
		const vWidth = new Float64Array(maxTotalVertices);
		const vHeight = new Float64Array(maxTotalVertices);
		const vSortWeight = new Float64Array(maxTotalVertices);
		const vIsDummy = new Uint8Array(maxTotalVertices);
		const upNeighbors: number[][] = Array.from({ length: connCount }, () => []);
		const downNeighbors: number[][] = Array.from({ length: connCount }, () => []);
		const layerVertices: number[][] = Array.from({ length: maxLayer + 1 }, () => []);

		for (let cu = 0; cu < connCount; cu += 1) {
			const g = connToGlobal[cu];
			vWidth[cu] = nodeW[g];
			vHeight[cu] = nodeH[g];
			vSortWeight[cu] = hopDist[cu] * 1000 + cycleRes.linearPos[cu];
			layerVertices[layerOf[cu]].push(cu);
		}

		let nextVId = connCount;
		let dummyCount = 0;
		const dummyChains: Array<{ readonly pairKey: number; readonly chain: number[] }> = [];
		const dummyW = direction === 'LR' ? DUMMY_THICKNESS : 8;
		const dummyH = direction === 'LR' ? 8 : DUMMY_THICKNESS;

		for (let i = 0; i < uniqueDagU.length; i += 1) {
			const u = uniqueDagU[i];
			const v = uniqueDagV[i];
			const lu = layerOf[u];
			const lv = layerOf[v];
			const span = lv - lu;
			if (span <= 1 || dummyCount + (span - 1) > MAX_DUMMY_NODES) {
				if (span === 1) {
					downNeighbors[u].push(v);
					upNeighbors[v].push(u);
				}
				continue;
			}
			const chain: number[] = [];
			let prevId = u;
			for (let l = lu + 1; l < lv; l += 1) {
				const dummyId = nextVId++;
				dummyCount += 1;
				vIsDummy[dummyId] = 1;
				vWidth[dummyId] = dummyW;
				vHeight[dummyId] = dummyH;
				vSortWeight[dummyId] = 500_000 + dummyCount;
				upNeighbors.push([prevId]);
				downNeighbors.push([]);
				downNeighbors[prevId].push(dummyId);
				layerVertices[l].push(dummyId);
				chain.push(dummyId);
				prevId = dummyId;
			}
			downNeighbors[prevId].push(v);
			upNeighbors[v].push(prevId);
			dummyChains.push({ pairKey: u * connCount + v, chain });
		}

		const totalVertices = nextVId;
		const posInLayer = new Int32Array(totalVertices);
		for (let l = 0; l <= maxLayer; l += 1) {
			const ids = layerVertices[l];
			ids.sort((a, b) => vSortWeight[a] - vSortWeight[b] || a - b);
			for (let idx = 0; idx < ids.length; idx += 1) {
				posInLayer[ids[idx]] = idx;
			}
		}

		// 4-проходная минимизация пересечений по барицентру
		const baryScores = new Float64Array(totalVertices);
		const reorderLayer = (layerIdx: number, neighborMap: number[][]): void => {
			const ids = layerVertices[layerIdx];
			const len = ids.length;
			if (len <= 1) {
				return;
			}
			for (let i = 0; i < len; i += 1) {
				const id = ids[i];
				const nbrs = neighborMap[id];
				const deg = nbrs.length;
				if (deg === 0) {
					baryScores[id] = i;
				} else {
					let sum = 0;
					for (let j = 0; j < deg; j += 1) {
						sum += posInLayer[nbrs[j]];
					}
					baryScores[id] = sum / deg;
				}
			}
			ids.sort((a, b) => baryScores[a] - baryScores[b] || posInLayer[a] - posInLayer[b]);
			for (let i = 0; i < len; i += 1) {
				posInLayer[ids[i]] = i;
			}
		};

		for (let sweep = 0; sweep < BARYCENTER_SWEEPS; sweep += 1) {
			if (sweep % 2 === 0) {
				for (let l = 1; l <= maxLayer; l += 1) {
					reorderLayer(l, upNeighbors);
				}
			} else {
				for (let l = maxLayer - 1; l >= 0; l -= 1) {
					reorderLayer(l, downNeighbors);
				}
			}
		}

		// Координаты слоёв и узлов
		const layerThickness = new Float64Array(maxLayer + 1);
		for (let l = 0; l <= maxLayer; l += 1) {
			const ids = layerVertices[l];
			let maxT = 0;
			for (let i = 0; i < ids.length; i += 1) {
				const id = ids[i];
				const t = direction === 'LR' ? vWidth[id] : vHeight[id];
				if (t > maxT) {
					maxT = t;
				}
			}
			layerThickness[l] = maxT;
		}

		const layerStartCoord = new Float64Array(maxLayer + 1);
		for (let l = 1; l <= maxLayer; l += 1) {
			layerStartCoord[l] = layerStartCoord[l - 1] + layerThickness[l - 1] + layerGap;
		}

		const dummyPosX = new Float64Array(totalVertices);
		const dummyPosY = new Float64Array(totalVertices);
		const dummyGap = Math.min(12, nodeGap);
		let minX = Infinity;
		let maxX = -Infinity;
		let minY = Infinity;
		let maxY = -Infinity;

		for (let l = 0; l <= maxLayer; l += 1) {
			const ids = layerVertices[l];
			let totalCross = 0;
			for (let i = 0; i < ids.length; i += 1) {
				const id = ids[i];
				totalCross += direction === 'LR' ? vHeight[id] : vWidth[id];
				if (i > 0) {
					totalCross += vIsDummy[id] === 1 ? dummyGap : nodeGap;
				}
			}
			let cursor = -totalCross / 2;
			let realOrder = 0;

			for (let i = 0; i < ids.length; i += 1) {
				const id = ids[i];
				const isDummy = vIsDummy[id] === 1;
				if (i > 0) {
					cursor += isDummy ? dummyGap : nodeGap;
				}
				const w = vWidth[id];
				const h = vHeight[id];
				if (direction === 'LR') {
					const x = layerStartCoord[l] + (layerThickness[l] - w) / 2;
					const y = cursor;
					cursor += h;
					if (isDummy) {
						dummyPosX[id] = x + w / 2;
						dummyPosY[id] = y + h / 2;
					} else {
						const g = connToGlobal[id];
						boxX[g] = x;
						boxY[g] = y;
						boxLayer[g] = l;
						boxOrder[g] = realOrder++;
						if (x < minX) { minX = x; }
						if (x + w > maxX) { maxX = x + w; }
						if (y < minY) { minY = y; }
						if (y + h > maxY) { maxY = y + h; }
					}
				} else {
					const x = cursor;
					const y = layerStartCoord[l] + (layerThickness[l] - h) / 2;
					cursor += w;
					if (isDummy) {
						dummyPosX[id] = x + w / 2;
						dummyPosY[id] = y + h / 2;
					} else {
						const g = connToGlobal[id];
						boxX[g] = x;
						boxY[g] = y;
						boxLayer[g] = l;
						boxOrder[g] = realOrder++;
						if (x < minX) { minX = x; }
						if (x + w > maxX) { maxX = x + w; }
						if (y < minY) { minY = y; }
						if (y + h > maxY) { maxY = y + h; }
					}
				}
			}
		}

		for (let i = 0; i < dummyChains.length; i += 1) {
			const { pairKey, chain } = dummyChains[i];
			const pts: ErLayoutPoint[] = new Array(chain.length);
			for (let j = 0; j < chain.length; j += 1) {
				const dId = chain[j];
				pts[j] = { x: dummyPosX[dId], y: dummyPosY[dId] };
			}
			dummyChainPoints.set(pairKey, pts);
		}

		connectedMinX = Number.isFinite(minX) ? minX : 0;
		connectedMaxX = Number.isFinite(maxX) ? maxX : 0;
		connectedMaxY = Number.isFinite(maxY) ? maxY : 0;
	}

	// Компактная сетка для изолированных узлов (degree = 0)
	if (isolatedIds.length > 0) {
		isolatedIds.sort((a, b) => isSeed[b] - isSeed[a] || a - b);
		const isoLen = isolatedIds.length;
		const cols = Math.max(1, Math.ceil(Math.sqrt(isoLen * 1.5)));
		let cellW = 0;
		let cellH = 0;
		for (let i = 0; i < isoLen; i += 1) {
			const g = isolatedIds[i];
			if (nodeW[g] > cellW) { cellW = nodeW[g]; }
			if (nodeH[g] > cellH) { cellH = nodeH[g]; }
		}
		const usedCols = Math.min(cols, isoLen);
		const totalGridW = usedCols * cellW + Math.max(0, usedCols - 1) * nodeGap;
		const connectedCenterX = connCount > 0 ? (connectedMinX + connectedMaxX) / 2 : totalGridW / 2;
		const gridStartX = connCount > 0 ? connectedCenterX - totalGridW / 2 : 0;
		const gridStartY = connCount > 0 ? connectedMaxY + layerGap : 0;

		for (let idx = 0; idx < isoLen; idx += 1) {
			const g = isolatedIds[idx];
			const col = idx % cols;
			const row = Math.floor(idx / cols);
			boxX[g] = gridStartX + col * (cellW + nodeGap) + (cellW - nodeW[g]) / 2;
			boxY[g] = gridStartY + row * (cellH + nodeGap) + (cellH - nodeH[g]) / 2;
			boxLayer[g] = connectedMaxLayer + 1 + row;
			boxOrder[g] = col;
		}
	}

	// Группировка параллельных рёбер по числовому ключу неупорядоченной пары
	const parallelGroups = new Map<number, number[]>();
	for (let i = 0; i < validCount; i += 1) {
		const gs = edgeSrc[i];
		const gt = edgeTgt[i];
		if (gs === gt) {
			continue;
		}
		const a = gs < gt ? gs : gt;
		const b = gs < gt ? gt : gs;
		const pairId = a * n + b;
		let list = parallelGroups.get(pairId);
		if (!list) {
			list = [];
			parallelGroups.set(pairId, list);
		}
		list.push(i);
	}

	const layoutEdges: ErLayoutEdge[] = new Array(validCount);
	for (let i = 0; i < validCount; i += 1) {
		const e = validEdgeList[i];
		const gs = edgeSrc[i];
		const gt = edgeTgt[i];
		const sx = boxX[gs];
		const sy = boxY[gs];
		const sw = nodeW[gs];
		const sh = nodeH[gs];
		const label = formatErEdgeLabel(e, showVia);

		if (gs === gt) {
			const rx = sx + sw;
			const ty = sy;
			layoutEdges[i] = {
				sourceKey: e.sourceKey,
				targetKey: e.targetKey,
				kind: e.kind,
				cardinality: e.cardinality,
				via: e.via,
				points: [
					{ x: rx - 16, y: ty },
					{ x: rx - 16, y: ty - 22 },
					{ x: rx + 22, y: ty - 22 },
					{ x: rx + 22, y: ty + 14 },
					{ x: rx, y: ty + 14 },
				],
				labelPos: { x: rx + 10, y: ty - 26 },
				label,
			};
			continue;
		}

		const tx = boxX[gt];
		const ty = boxY[gt];
		const tw = nodeW[gt];
		const th = nodeH[gt];

		const isRev = reversedEdges[i] === 1;
		const dagU = globalToConn[isRev ? gt : gs];
		const dagV = globalToConn[isRev ? gs : gt];
		const rawChain = dummyChainPoints.get(dagU * connCount + dagV);
		let waypoints: ErLayoutPoint[] = rawChain ? (isRev ? [...rawChain].reverse() : [...rawChain]) : [];

		const srcCenter: ErLayoutPoint = { x: sx + sw / 2, y: sy + sh / 2 };
		const tgtCenter: ErLayoutPoint = { x: tx + tw / 2, y: ty + th / 2 };

		const a = gs < gt ? gs : gt;
		const b = gs < gt ? gt : gs;
		const siblings = parallelGroups.get(a * n + b);
		if (siblings && siblings.length > 1) {
			const siblingPos = siblings.indexOf(i);
			const offset = (siblingPos - (siblings.length - 1) / 2) * 18;
			if (Math.abs(offset) > 0.01) {
				const dx = tgtCenter.x - srcCenter.x;
				const dy = tgtCenter.y - srcCenter.y;
				const len = Math.hypot(dx, dy) || 1;
				const nx = -dy / len;
				const ny = dx / len;
				if (waypoints.length === 0) {
					waypoints = [
						{
							x: (srcCenter.x + tgtCenter.x) / 2 + nx * offset,
							y: (srcCenter.y + tgtCenter.y) / 2 + ny * offset,
						},
					];
				} else {
					waypoints = waypoints.map((pt) => ({
						x: pt.x + nx * offset,
						y: pt.y + ny * offset,
					}));
				}
			}
		}

		const firstTarget = waypoints[0] ?? tgtCenter;
		const lastSource = waypoints[waypoints.length - 1] ?? srcCenter;
		const startPt = boxExit({ x: sx, y: sy, width: sw, height: sh }, firstTarget);
		const endPt = boxExit({ x: tx, y: ty, width: tw, height: th }, lastSource);
		const points: ErLayoutPoint[] = [startPt, ...waypoints, endPt];

		const midIdx = Math.floor((points.length - 1) / 2);
		const segA = points[midIdx];
		const segB = points[midIdx + 1] ?? segA;
		const labelPos: ErLayoutPoint = {
			x: (segA.x + segB.x) / 2,
			y: (segA.y + segB.y) / 2,
		};

		layoutEdges[i] = {
			sourceKey: e.sourceKey,
			targetKey: e.targetKey,
			kind: e.kind,
			cardinality: e.cardinality,
			via: e.via,
			points,
			labelPos,
			label,
		};
	}

	const layoutNodes: ErLayoutNode[] = new Array(n);
	let bMinX = Infinity;
	let bMinY = Infinity;
	let bMaxX = -Infinity;
	let bMaxY = -Infinity;

	for (let i = 0; i < n; i += 1) {
		const x = boxX[i];
		const y = boxY[i];
		const w = nodeW[i];
		const h = nodeH[i];
		layoutNodes[i] = {
			key: sortedNodes[i].key,
			x,
			y,
			width: w,
			height: h,
			layer: boxLayer[i],
			order: boxOrder[i],
			isSeed: isSeed[i] === 1,
			label: nodeLabels[i],
		};
		if (x < bMinX) { bMinX = x; }
		if (y < bMinY) { bMinY = y; }
		if (x + w > bMaxX) { bMaxX = x + w; }
		if (y + h > bMaxY) { bMaxY = y + h; }
	}

	for (let i = 0; i < layoutEdges.length; i += 1) {
		const pts = layoutEdges[i].points;
		for (let j = 0; j < pts.length; j += 1) {
			const pt = pts[j];
			if (pt.x < bMinX) { bMinX = pt.x; }
			if (pt.y < bMinY) { bMinY = pt.y; }
			if (pt.x > bMaxX) { bMaxX = pt.x; }
			if (pt.y > bMaxY) { bMaxY = pt.y; }
		}
	}

	if (!Number.isFinite(bMinX)) {
		bMinX = 0;
		bMinY = 0;
		bMaxX = 0;
		bMaxY = 0;
	}

	return {
		nodes: layoutNodes,
		edges: layoutEdges,
		bounds: {
			minX: bMinX,
			minY: bMinY,
			width: Math.max(0, bMaxX - bMinX),
			height: Math.max(0, bMaxY - bMinY),
		},
		durationMs: performance.now() - t0,
	};
}

export type { NodeBox };
