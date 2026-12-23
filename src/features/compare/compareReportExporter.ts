/**
 * Экспорт аудит-отчётов сравнения и объединения 1C:EDT в форматы HTML (автономный UTF-8
 * без внешних CDN и скриптов в стиле 1C-AGY Studio UI) и Markdown.
 *
 * Чистый Node-модуль без импорта `vscode`.
 *
 * @module compareReportExporter
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { filterCompareNodes } from './compareEngine';
import type {
	CompareNodeDto,
	CompareNodeStatus,
	CompareSession,
	ComparisonFilterKind,
	MergeRule,
	SupportState,
} from './compareTypes';
import type { ExecuteMergeResult } from './mergeExecutor';

export type CompareReportFormat = 'html' | 'markdown';

export interface ExportCompareReportOptions {
	readonly title?: string;
	readonly filter?: ComparisonFilterKind;
	readonly search?: string;
	readonly subsystemId?: string;
	readonly supportState?: SupportState;
	readonly includeIdentical?: boolean;
	readonly mergeResult?: ExecuteMergeResult;
	readonly generatedAt?: Date | number;
}

const STATUS_LABELS: Readonly<Record<CompareNodeStatus, string>> = {
	IDENTICAL: 'Идентичен',
	MODIFIED: 'Изменён',
	ONLY_MAIN: 'Только в главном',
	ONLY_OTHER: 'Только во втором',
	ADDED_IN_OTHER: 'Добавлен во втором',
	DELETED_IN_OTHER: 'Удалён во втором',
	CONFLICT: 'Конфликт',
};

const SUPPORT_LABELS: Readonly<Record<SupportState, string>> = {
	locked: '🔒 Не редактируется',
	editable: '🔓 С разрешением изменений',
	custom: '✦ Собственный / без поддержки',
};

const MERGE_RULE_LABELS: Readonly<Record<MergeRule, string>> = {
	TAKE_MAIN: 'Взять из главного',
	TAKE_OTHER: 'Взять из второго',
	MERGE: 'Объединить',
	MERGE_PREFER_MAIN: 'Объединить (приоритет главного)',
	MERGE_PREFER_OTHER: 'Объединить (приоритет второго)',
	CUSTOM_MERGE: 'Ручное объединение',
	SKIP: 'Пропустить',
	UNDECIDED: 'Не решено',
};

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function escapeMdCell(value: string): string {
	return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function formatTimestamp(input?: Date | number): string {
	const d = input instanceof Date ? input : new Date(input ?? Date.now());
	return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function selectReportNodes(session: CompareSession, options: ExportCompareReportOptions): CompareNodeDto[] {
	const nodes = filterCompareNodes(session, {
		filter: options.filter ?? (options.includeIdentical ? 'ALL' : 'DIFFS_ONLY'),
		search: options.search,
		subsystemId: options.subsystemId,
		supportState: options.supportState,
	});
	if (options.includeIdentical === false) {
		return nodes.filter((n) => n.status !== 'IDENTICAL');
	}
	return nodes;
}

function statusBadgeClass(status: CompareNodeStatus): string {
	switch (status) {
		case 'CONFLICT':
			return 'badge-danger';
		case 'MODIFIED':
			return 'badge-warn';
		case 'ADDED_IN_OTHER':
		case 'ONLY_OTHER':
			return 'badge-ok';
		case 'DELETED_IN_OTHER':
		case 'ONLY_MAIN':
			return 'badge-info';
		default:
			return 'badge-muted';
	}
}

/**
 * Формирует структурированный аудит-отчёт сравнения и объединения в формате Markdown.
 */
export function exportCompareReportMarkdown(
	session: CompareSession,
	options: ExportCompareReportOptions = {}
): string {
	const title = options.title ?? 'Отчёт сравнения и объединения 1C:EDT';
	const generatedAt = formatTimestamp(options.generatedAt);
	const nodes = selectReportNodes(session, options);
	const diffsTotal = session.stats.total - session.stats.identical;

	const lines: string[] = [
		`# ${title}`,
		'',
		`- **Дата формирования:** ${generatedAt}`,
		`- **Режим сравнения:** ${session.mode === 'threeWay' ? '3-way (с общим предком)' : '2-way'}`,
		`- **Стратегия сопоставления:** \`${session.matchingStrategy}\``,
		`- **Главный источник:** ${session.mainSource.label} (\`${session.mainSource.originalTarget}\`)`,
		`- **Второй источник:** ${session.otherSource.label} (\`${session.otherSource.originalTarget}\`)`,
	];

	if (session.ancestorSource) {
		lines.push(`- **Общий предок:** ${session.ancestorSource.label} (\`${session.ancestorSource.originalTarget}\`)`);
	}

	lines.push(
		'',
		'## Сводная статистика',
		'',
		'| Показатель | Значение |',
		'|---|---:|',
		`| Всего объектов | ${session.stats.total} |`,
		`| Всего различий | ${diffsTotal} |`,
		`| Идентичных | ${session.stats.identical} |`,
		`| Fast-Path Skip (SHA-1) | ${session.stats.fastSkipped} |`,
		`| Изменено (в т.ч. конфликты) | ${session.stats.modified} |`,
		`| Изменены дважды | ${session.stats.twiceChanged} |`,
		`| Конфликтов | ${session.stats.conflicting} |`,
		`| Совпадающих правок (twiceChangedSame) | ${session.stats.twiceChangedSame} |`,
		`| Добавлено во втором | ${session.stats.addedInOther} |`,
		`| Удалено во втором | ${session.stats.deletedInOther} |`,
		`| Только в главном | ${session.stats.onlyMain} |`,
		`| Только во втором | ${session.stats.onlyOther} |`,
		`| Проверено (ревью) | ${session.stats.reviewed} / ${diffsTotal} |`,
		`| Время сравнения | ${session.stats.durationMs} мс |`,
		''
	);

	if (options.mergeResult) {
		const mr = options.mergeResult;
		lines.push(
			'## Результат выполнения объединения',
			'',
			`- **Применено объектов:** ${mr.appliedCount} (добавлено: ${mr.addedCount}, обновлено: ${mr.updatedCount}, удалено: ${mr.deletedCount}, пропущено: ${mr.skippedCount})`,
			`- **Затронуто файлов:** ${mr.touchedFiles.length}`,
			`- **Каталог отката:** \`${mr.backupDir}\``,
			`- **Длительность выполнения:** ${mr.durationMs} мс`,
			''
		);
		if (mr.warnings.length > 0) {
			lines.push('### Предупреждения при объединении', '');
			for (const w of mr.warnings) {
				lines.push(`- ${w}`);
			}
			lines.push('');
		}
	}

	lines.push(
		`## Детализация по объектам (${nodes.length})`,
		'',
		'| Объект | Тип | Статус | Поддержка | Дважды изм. | Конфликт | Правило объединения | Проверено |',
		'|---|---|---|---|---|---|---|---|'
	);

	for (const node of nodes) {
		const fullName = node.otherName && node.otherName !== node.name ? `${node.name} ↔ ${node.otherName}` : node.name;
		lines.push(
			`| ${escapeMdCell(fullName)} | \`${escapeMdCell(node.mdType)}\` | ${escapeMdCell(STATUS_LABELS[node.status])} | ${escapeMdCell(SUPPORT_LABELS[node.supportState])} | ${node.twiceChanged ? 'Да' : 'Нет'} | ${node.conflicting ? 'Да' : 'Нет'} | ${escapeMdCell(MERGE_RULE_LABELS[node.mergeRule])} | ${node.reviewed ? 'Да' : 'Нет'} |`
		);
	}

	lines.push('');
	return lines.join('\n');
}

/**
 * Формирует автономный UTF-8 HTML-отчёт в стиле `1C-AGY Studio UI` без внешних CDN и скриптов.
 */
export function exportCompareReportHtml(
	session: CompareSession,
	options: ExportCompareReportOptions = {}
): string {
	const title = options.title ?? 'Отчёт сравнения и объединения 1C:EDT';
	const generatedAt = formatTimestamp(options.generatedAt);
	const nodes = selectReportNodes(session, options);
	const diffsTotal = session.stats.total - session.stats.identical;

	const rowsHtml = nodes
		.map((node) => {
			const fullName =
				node.otherName && node.otherName !== node.name ? `${node.name} ↔ ${node.otherName}` : node.name;
			const subs = node.subsystemIds.length > 0 ? node.subsystemIds.join(', ') : '—';
			return [
				'<tr>',
				`  <td class="col-obj"><div class="obj-name">${escapeHtml(fullName)}</div><div class="obj-sub">${escapeHtml(subs)}</div></td>`,
				`  <td><code>${escapeHtml(node.mdType)}</code></td>`,
				`  <td><span class="badge ${statusBadgeClass(node.status)}">${escapeHtml(STATUS_LABELS[node.status])}</span></td>`,
				`  <td>${escapeHtml(SUPPORT_LABELS[node.supportState])}</td>`,
				`  <td class="col-center">${node.twiceChanged ? '<span class="badge badge-warn">⚡ Да</span>' : '—'}</td>`,
				`  <td class="col-center">${node.conflicting ? '<span class="badge badge-danger">Конфликт</span>' : '—'}</td>`,
				`  <td><span class="rule-pill">${escapeHtml(MERGE_RULE_LABELS[node.mergeRule])}</span></td>`,
				`  <td class="col-center">${node.reviewed ? '<span class="badge badge-ok">✓</span>' : '—'}</td>`,
				'</tr>',
			].join('\n');
		})
		.join('\n');

	const mergeSectionHtml = options.mergeResult
		? [
				'<section class="card">',
				'  <h2>Результат выполнения объединения</h2>',
				'  <div class="kpi-grid">',
				`    <div class="kpi"><div class="kpi-val">${options.mergeResult.appliedCount}</div><div class="kpi-lbl">Применено</div></div>`,
				`    <div class="kpi"><div class="kpi-val">${options.mergeResult.addedCount}</div><div class="kpi-lbl">Добавлено</div></div>`,
				`    <div class="kpi"><div class="kpi-val">${options.mergeResult.updatedCount}</div><div class="kpi-lbl">Обновлено</div></div>`,
				`    <div class="kpi"><div class="kpi-val">${options.mergeResult.deletedCount}</div><div class="kpi-lbl">Удалено</div></div>`,
				`    <div class="kpi"><div class="kpi-val">${options.mergeResult.touchedFiles.length}</div><div class="kpi-lbl">Файлов записано</div></div>`,
				`    <div class="kpi"><div class="kpi-val">${options.mergeResult.durationMs} мс</div><div class="kpi-lbl">Время слияния</div></div>`,
				'  </div>',
				`  <p class="meta-note">Резервная копия для отката: <code>${escapeHtml(options.mergeResult.backupDir)}</code></p>`,
				options.mergeResult.warnings.length > 0
					? `<ul class="warn-list">${options.mergeResult.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`
					: '',
				'</section>',
			].join('\n')
		: '';

	return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(title)}</title>
<style>
  :root {
    --agy-bg: #f8fafc;
    --agy-surface: #ffffff;
    --agy-surface-2: #f1f5f9;
    --agy-border: #cbd5e1;
    --agy-text: #0f172a;
    --agy-muted: #475569;
    --agy-accent: #0f766e;
    --agy-accent-2: #4f46e5;
    --agy-ok: #15803d;
    --agy-ok-soft: rgba(21, 128, 61, 0.12);
    --agy-warn: #a16207;
    --agy-warn-soft: rgba(161, 98, 7, 0.12);
    --agy-danger: #b91c1c;
    --agy-danger-soft: rgba(185, 28, 28, 0.12);
    --agy-info: #1d4ed8;
    --agy-info-soft: rgba(29, 78, 216, 0.12);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --agy-bg: #0f172a;
      --agy-surface: #1e293b;
      --agy-surface-2: #0b1220;
      --agy-border: #334155;
      --agy-text: #f1f5f9;
      --agy-muted: #94a3b8;
      --agy-accent: #14b8a6;
      --agy-accent-2: #6366f1;
      --agy-ok: #4ade80;
      --agy-ok-soft: rgba(74, 222, 128, 0.15);
      --agy-warn: #facc15;
      --agy-warn-soft: rgba(250, 204, 21, 0.15);
      --agy-danger: #f87171;
      --agy-danger-soft: rgba(248, 113, 113, 0.15);
      --agy-info: #60a5fa;
      --agy-info-soft: rgba(96, 165, 250, 0.15);
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 24px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--agy-bg);
    color: var(--agy-text);
    line-height: 1.5;
  }
  .container { max-width: 1280px; margin: 0 auto; display: grid; gap: 16px; }
  .header {
    background: var(--agy-surface);
    border: 1px solid var(--agy-border);
    border-top: 4px solid var(--agy-accent);
    border-radius: 10px;
    padding: 20px 24px;
  }
  h1 { margin: 0 0 8px 0; font-size: 22px; }
  h2 { margin: 0 0 12px 0; font-size: 16px; }
  .meta-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
    gap: 8px 16px;
    font-size: 13px;
    color: var(--agy-muted);
  }
  .meta-grid strong { color: var(--agy-text); }
  .card {
    background: var(--agy-surface);
    border: 1px solid var(--agy-border);
    border-radius: 10px;
    padding: 18px 20px;
  }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 10px;
  }
  .kpi {
    background: var(--agy-surface-2);
    border: 1px solid var(--agy-border);
    border-radius: 8px;
    padding: 10px 12px;
  }
  .kpi-val { font-size: 20px; font-weight: 700; }
  .kpi-lbl { font-size: 12px; color: var(--agy-muted); }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { padding: 8px 10px; border-bottom: 1px solid var(--agy-border); text-align: left; vertical-align: top; }
  th { background: var(--agy-surface-2); font-weight: 600; position: sticky; top: 0; }
  .col-center { text-align: center; white-space: nowrap; }
  .obj-name { font-weight: 600; }
  .obj-sub { font-size: 11px; color: var(--agy-muted); }
  code {
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 12px;
    background: var(--agy-surface-2);
    padding: 1px 5px;
    border-radius: 4px;
  }
  .badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
  }
  .badge-ok { color: var(--agy-ok); background: var(--agy-ok-soft); }
  .badge-warn { color: var(--agy-warn); background: var(--agy-warn-soft); }
  .badge-danger { color: var(--agy-danger); background: var(--agy-danger-soft); }
  .badge-info { color: var(--agy-info); background: var(--agy-info-soft); }
  .badge-muted { color: var(--agy-muted); background: var(--agy-surface-2); }
  .rule-pill {
    display: inline-block;
    padding: 2px 8px;
    border: 1px solid var(--agy-border);
    border-radius: 6px;
    font-size: 12px;
    background: var(--agy-surface-2);
  }
  .meta-note { margin: 12px 0 0 0; font-size: 12px; color: var(--agy-muted); }
  .warn-list { margin: 10px 0 0 0; padding-left: 20px; color: var(--agy-warn); font-size: 13px; }
</style>
</head>
<body>
<div class="container">
  <header class="header">
    <h1>${escapeHtml(title)}</h1>
    <div class="meta-grid">
      <div><strong>Сформирован:</strong> ${escapeHtml(generatedAt)}</div>
      <div><strong>Режим:</strong> ${session.mode === 'threeWay' ? '3-way (с общим предком)' : '2-way'} · <code>${escapeHtml(session.matchingStrategy)}</code></div>
      <div><strong>Главный:</strong> ${escapeHtml(session.mainSource.label)} (<code>${escapeHtml(session.mainSource.originalTarget)}</code>)</div>
      <div><strong>Второй:</strong> ${escapeHtml(session.otherSource.label)} (<code>${escapeHtml(session.otherSource.originalTarget)}</code>)</div>
      ${session.ancestorSource ? `<div><strong>Общий предок:</strong> ${escapeHtml(session.ancestorSource.label)} (<code>${escapeHtml(session.ancestorSource.originalTarget)}</code>)</div>` : ''}
    </div>
  </header>

  <section class="card">
    <h2>Сводная статистика</h2>
    <div class="kpi-grid">
      <div class="kpi"><div class="kpi-val">${session.stats.total}</div><div class="kpi-lbl">Всего объектов</div></div>
      <div class="kpi"><div class="kpi-val">${diffsTotal}</div><div class="kpi-lbl">Различий</div></div>
      <div class="kpi"><div class="kpi-val">${session.stats.twiceChanged}</div><div class="kpi-lbl">Изменены дважды</div></div>
      <div class="kpi"><div class="kpi-val">${session.stats.conflicting}</div><div class="kpi-lbl">Конфликтов</div></div>
      <div class="kpi"><div class="kpi-val">${session.stats.fastSkipped}</div><div class="kpi-lbl">Fast-Path Skip</div></div>
      <div class="kpi"><div class="kpi-val">${session.stats.reviewed} / ${diffsTotal}</div><div class="kpi-lbl">Проверено (ревью)</div></div>
      <div class="kpi"><div class="kpi-val">${session.stats.durationMs} мс</div><div class="kpi-lbl">Время сравнения</div></div>
    </div>
  </section>

  ${mergeSectionHtml}

  <section class="card">
    <h2>Объекты (${nodes.length})</h2>
    <table>
      <thead>
        <tr>
          <th>Объект / Подсистемы</th>
          <th>Тип</th>
          <th>Статус</th>
          <th>Поддержка</th>
          <th>Дважды изм.</th>
          <th>Конфликт</th>
          <th>Правило объединения</th>
          <th>Ревью</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml || '<tr><td colspan="8">Нет объектов, удовлетворяющих фильтру отчёта.</td></tr>'}
      </tbody>
    </table>
  </section>
</div>
</body>
</html>
`;
}

/**
 * Записывает аудит-отчёт сравнения в файл (`html` или `markdown`, UTF-8).
 */
export async function writeCompareReportToFile(
	session: CompareSession,
	filePath: string,
	format: CompareReportFormat,
	options: ExportCompareReportOptions = {}
): Promise<void> {
	const resolved = path.resolve(filePath);
	await fs.mkdir(path.dirname(resolved), { recursive: true });
	const content =
		format === 'html'
			? exportCompareReportHtml(session, options)
			: exportCompareReportMarkdown(session, options);
	await fs.writeFile(resolved, content, 'utf8');
}
