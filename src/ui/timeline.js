import { diffCalendarDays, formatShortDate } from '../core/dateUtils.js';

function escSVG(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Render an editorial SVG backward-schedule Gantt chart showing every task,
 * dependency connector arrows, safety buffer zone, and today's reference line.
 */
export function renderTimelineSVG(container, schedule, referenceToday, onTaskClick) {
  if (!schedule.valid || schedule.scheduledTasks.length === 0) {
    container.innerHTML =
      '<div class="empty-state">Add requirements to visualize the backward schedule timeline.</div>';
    return;
  }

  const tasks = schedule.scheduledTasks;
  const minDate = schedule.lastSafeStartDate;
  const maxDate = schedule.advertisedDeadline;

  // Include a slight padding around start/end
  const totalSpanDays = Math.max(1, diffCalendarDays(minDate, maxDate));

  const viewWidth = 600;
  const labelWidth = 176;
  const rightPad = 24;
  const chartWidth = viewWidth - labelWidth - rightPad;
  const topPad = 34;
  const rowHeight = 36;
  const bottomPad = 28;
  const viewHeight = topPad + tasks.length * rowHeight + bottomPad;

  const xForDate = (iso) => {
    const offset = diffCalendarDays(minDate, iso);
    const ratio = Math.max(0, Math.min(1, offset / totalSpanDays));
    return labelWidth + ratio * chartWidth;
  };

  // Buffer zone coordinates
  const xComfort = xForDate(schedule.comfortableDeadline);
  const xOfficial = xForDate(schedule.advertisedDeadline);

  // Tick dates (4–5 evenly spaced ticks)
  const tickCount = Math.min(5, Math.max(2, totalSpanDays));
  const ticks = [];
  for (let i = 0; i <= tickCount; i++) {
    const ratio = i / tickCount;
    const x = labelWidth + ratio * chartWidth;
    const daysFromMin = Math.round(ratio * totalSpanDays);
    // Derive tick ISO by offsetting minDate
    const dt = new Date(`${minDate}T00:00:00`);
    dt.setDate(dt.getDate() + daysFromMin);
    const label = dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    ticks.push({ x, label });
  }

  // Row index map for dependency arrows
  const rowY = new Map();
  tasks.forEach((t, idx) => {
    rowY.set(t.id, topPad + idx * rowHeight + rowHeight / 2);
  });

  // Dependency connector paths
  const arrows = [];
  for (const t of tasks) {
    const y2 = rowY.get(t.id);
    const x2 = xForDate(t.startBy);
    for (const depId of t.dependsOn || []) {
      const depTask = tasks.find((cand) => cand.id === depId);
      if (!depTask) continue;
      const y1 = rowY.get(depId);
      const x1 = xForDate(depTask.finishBy);
      const isCrit = t.isCritical && depTask.isCritical;
      const stroke = isCrit ? '#b23a2e' : '#b7b2a6';
      const opacity = isCrit ? '0.65' : '0.5';
      const midX = x1 + Math.max(8, (x2 - x1) / 2);
      const path =
        Math.abs(x2 - x1) < 6
          ? `M ${x1} ${y1} L ${x1} ${y2} L ${x2} ${y2}`
          : `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
      arrows.push(
        `<path d="${path}" fill="none" stroke="${stroke}" stroke-opacity="${opacity}" stroke-width="${isCrit ? 1.5 : 1.1}" stroke-dasharray="${isCrit ? '' : '3 2'}" />`
      );
    }
  }

  // Optional TODAY marker line
  let todayMarker = '';
  if (referenceToday) {
    const todayDiff = diffCalendarDays(minDate, referenceToday);
    if (todayDiff >= 0 && todayDiff <= totalSpanDays) {
      const xToday = xForDate(referenceToday);
      todayMarker = `
        <g>
          <line x1="${xToday}" y1="${topPad - 10}" x2="${xToday}" y2="${viewHeight - bottomPad + 4}" stroke="#286448" stroke-width="1.5" stroke-dasharray="3 3" />
          <rect x="${xToday - 21}" y="${topPad - 24}" width="42" height="14" rx="4" fill="#286448" />
          <text x="${xToday}" y="${topPad - 14}" text-anchor="middle" font-size="8.5" font-weight="600" fill="#ffffff" font-family="Inter, sans-serif">TODAY</text>
        </g>`;
    }
  }

  // Bars
  const bars = tasks
    .map((t, idx) => {
      const yCenter = topPad + idx * rowHeight + rowHeight / 2;
      const barH = 18;
      const yBar = yCenter - barH / 2;
      const x1 = xForDate(t.startBy);
      const x2 = xForDate(t.finishBy);
      const width = Math.max(8, x2 - x1);
      const fill = t.isCritical ? '#b23a2e' : '#6c7c87';
      const label = t.title.length > 24 ? `${t.title.slice(0, 23)}…` : t.title;
      const dateRange = `${formatShortDate(t.startBy)} → ${formatShortDate(t.finishBy)}`;

      return `
        <g class="tl-bar-group" data-task-id="${escSVG(t.id)}">
          <title>${escSVG(t.title)} (${t.durationDays}d) • ${escSVG(dateRange)}${t.isCritical ? ' • Critical path' : ''}${t.slackDays > 0 ? ` • ${t.slackDays}d slack` : ''}</title>
          <line x1="${labelWidth}" y1="${yCenter}" x2="${viewWidth - rightPad}" y2="${yCenter}" stroke="#f0ede6" stroke-width="1" />
          <text x="${labelWidth - 10}" y="${yCenter + 4}" text-anchor="end" font-size="11" font-weight="${t.isCritical ? '600' : '400'}" fill="${t.isCritical ? '#1a1917' : '#5c584f'}" font-family="Inter, sans-serif">${escSVG(label)}</text>
          <rect class="tl-bar" x="${x1}" y="${yBar}" width="${width}" height="${barH}" rx="4" fill="${fill}" fill-opacity="${t.confirmed ? '0.92' : '0.68'}" />
          <text x="${x1 + width / 2}" y="${yCenter + 3.5}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#ffffff" font-family="JetBrains Mono, monospace">${width > 26 ? `${t.durationDays}d` : ''}</text>
        </g>`;
    })
    .join('');

  const svg = `
    <svg class="timeline-svg" viewBox="0 0 ${viewWidth} ${viewHeight}" role="img" aria-label="Backward schedule Gantt timeline">
      <defs>
        <pattern id="bufferHatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="8" height="8" fill="#f3efe6" />
          <line x1="0" y1="0" x2="0" y2="8" stroke="#dfd8c8" stroke-width="3" />
        </pattern>
      </defs>

      <!-- Buffer zone -->
      ${
        xOfficial > xComfort
          ? `<rect x="${xComfort}" y="${topPad - 4}" width="${xOfficial - xComfort}" height="${viewHeight - topPad - bottomPad + 4}" fill="url(#bufferHatch)" />`
          : ''
      }

      <!-- Grid ticks -->
      ${ticks
        .map(
          (tk) => `
          <line x1="${tk.x}" y1="${topPad - 4}" x2="${tk.x}" y2="${viewHeight - bottomPad}" stroke="#ece9e0" stroke-width="1" />
          <text x="${tk.x}" y="${viewHeight - 8}" text-anchor="middle" font-size="9.5" fill="#847f75" font-family="JetBrains Mono, monospace">${escSVG(tk.label)}</text>`
        )
        .join('')}

      <!-- Dependency arrows -->
      ${arrows.join('')}

      <!-- Task bars -->
      ${bars}

      <!-- Advertised deadline anchor line -->
      <line x1="${xOfficial}" y1="${topPad - 10}" x2="${xOfficial}" y2="${viewHeight - bottomPad + 4}" stroke="#1a1917" stroke-width="1.8" />
      <text x="${xOfficial}" y="${topPad - 14}" text-anchor="end" font-size="8.5" font-weight="600" fill="#1a1917" font-family="Inter, sans-serif">CLOSE</text>

      ${todayMarker}
    </svg>`;

  container.innerHTML = svg;

  container.querySelectorAll('.tl-bar-group').forEach((g) => {
    g.addEventListener('click', () => {
      const id = g.getAttribute('data-task-id');
      if (id && typeof onTaskClick === 'function') onTaskClick(id);
    });
  });
}
