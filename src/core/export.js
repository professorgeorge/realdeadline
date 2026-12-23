import { formatICSDate, nextDayISO } from './dateUtils.js';

function escapeICS(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

export function generateICS(plan, schedule) {
  const uidBase = `${plan.id || 'realdeadline'}-${Date.now()}`;
  const events = [];

  const pushEvent = (suffix, dateISO, summary, description) => {
    if (!dateISO) return;
    const dtStart = formatICSDate(dateISO);
    const dtEnd = formatICSDate(nextDayISO(dateISO));
    events.push(
      [
        'BEGIN:VEVENT',
        `UID:${uidBase}-${suffix}@realdeadline.local`,
        `DTSTAMP:${formatICSDate(new Date().toISOString().slice(0, 10))}T090000Z`,
        `DTSTART;VALUE=DATE:${dtStart}`,
        `DTEND;VALUE=DATE:${dtEnd}`,
        `SUMMARY:${escapeICS(summary)}`,
        `DESCRIPTION:${escapeICS(description)}`,
        'END:VEVENT',
      ].join('\r\n')
    );
  };

  pushEvent(
    'start',
    schedule.lastSafeStartDate,
    `[START] ${plan.title} — Last safe day to begin`,
    `Begin your earliest prerequisite step today to meet the comfortable submission target (${schedule.comfortableDeadline}) before the official close (${schedule.advertisedDeadline}).`
  );

  if (
    schedule.lastSupportRequestDate &&
    schedule.lastSupportRequestDate !== schedule.lastSafeStartDate
  ) {
    pushEvent(
      'support',
      schedule.lastSupportRequestDate,
      `[REQUEST] ${plan.title} — Last day to request supporting documents`,
      `Latest start date for supporting document/endorsement requests.`
    );
  }

  pushEvent(
    'comfort',
    schedule.comfortableDeadline,
    `[TARGET] ${plan.title} — Last comfortable submission`,
    `Recommended submission date keeping a ${plan.bufferDays}-day buffer before the advertised deadline.`
  );

  pushEvent(
    'official',
    schedule.advertisedDeadline,
    `[DEADLINE] ${plan.title} — Advertised deadline`,
    `Official closing date.`
  );

  schedule.scheduledTasks.forEach((t, idx) => {
    pushEvent(
      `task-${idx}`,
      t.startBy,
      `Start: ${t.title} (${t.durationDays}d)`,
      `Category: ${t.category}${t.isCritical ? ' • CRITICAL PATH' : ''} • Finish by: ${t.finishBy}${t.confirmed ? ' • Confirmed' : ' • Unconfirmed estimate'}`
    );
  });

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//RealDeadline//Backward Scheduler//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...events,
    'END:VCALENDAR',
  ].join('\r\n');
}

export function triggerDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
