/**
 * Timezone-safe YYYY-MM-DD date utilities for deterministic scheduling.
 */

export function todayISO() {
  const now = new Date();
  return toISODate(now);
}

export function toISODate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseISODate(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]) - 1;
  const d = Number(match[3]);
  const dt = new Date(y, m, d);
  if (Number.isNaN(dt.getTime())) return null;
  return dt;
}

export function isWeekend(date) {
  const day = date.getDay();
  return day === 0 || day === 6;
}

/**
 * Subtract N days (calendar or business days) from an ISO date string.
 */
export function subtractDays(iso, days, businessOnly = false) {
  const dt = parseISODate(iso);
  if (!dt) return iso;
  const count = Math.max(0, Math.round(Number(days) || 0));

  if (!businessOnly) {
    dt.setDate(dt.getDate() - count);
    return toISODate(dt);
  }

  let remaining = count;
  while (remaining > 0) {
    dt.setDate(dt.getDate() - 1);
    if (!isWeekend(dt)) {
      remaining -= 1;
    }
  }
  return toISODate(dt);
}

/**
 * Add N days (calendar or business days) to an ISO date string.
 */
export function addDays(iso, days, businessOnly = false) {
  const dt = parseISODate(iso);
  if (!dt) return iso;
  const count = Math.round(Number(days) || 0);
  if (count < 0) return subtractDays(iso, Math.abs(count), businessOnly);

  if (!businessOnly) {
    dt.setDate(dt.getDate() + count);
    return toISODate(dt);
  }

  let remaining = count;
  while (remaining > 0) {
    dt.setDate(dt.getDate() + 1);
    if (!isWeekend(dt)) {
      remaining -= 1;
    }
  }
  return toISODate(dt);
}

/**
 * Calendar day difference: (isoB - isoA). Positive if B is after A.
 */
export function diffCalendarDays(isoA, isoB) {
  const a = parseISODate(isoA);
  const b = parseISODate(isoB);
  if (!a || !b) return 0;
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / 86400000);
}

export function formatShortDate(iso) {
  const dt = parseISODate(iso);
  if (!dt) return '—';
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatFullDate(iso) {
  const dt = parseISODate(iso);
  if (!dt) return '—';
  return dt.toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatWeekdayShort(iso) {
  const dt = parseISODate(iso);
  if (!dt) return '';
  return dt.toLocaleDateString(undefined, { weekday: 'short' });
}

export function formatICSDate(iso) {
  return String(iso || '').replace(/-/g, '').slice(0, 8);
}

export function nextDayISO(iso) {
  return addDays(iso, 1, false);
}
