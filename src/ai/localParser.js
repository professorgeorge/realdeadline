import { normalizeExtractedPlan } from './schema.js';
import { parseISODate, toISODate } from '../core/dateUtils.js';

const WORD_NUMBERS = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fourteen: 14,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
};

const MONTHS = {
  january: 0, jan: 0,
  february: 1, feb: 1,
  march: 2, mar: 2,
  april: 3, apr: 3,
  may: 4,
  june: 5, jun: 5,
  july: 6, jul: 6,
  august: 7, aug: 7,
  september: 8, sep: 8, sept: 8,
  october: 9, oct: 9,
  november: 10, nov: 10,
  december: 11, dec: 11,
};

/**
 * Deterministic, offline, zero-AI rule parser for announcements and emails.
 */
export function parseAnnouncementLocally(text, referenceToday) {
  const raw = String(text || '').trim();
  if (!raw) {
    throw new Error('Paste an announcement or upload a text file first.');
  }

  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // 1. Infer title from first non-trivial heading line
  const firstLine = lines.find((l) => l.length > 4 && l.length < 90 && !/^[-*•]/.test(l));
  const title = firstLine
    ? firstLine.replace(/^(subject|re|fw|deadline|call for):\s*/i, '').trim()
    : 'Extracted Deadline';

  // 2. Detect business/working days mode
  const businessDaysOnly = /\b(business|working)\s+days?\b/i.test(raw);

  // 3. Detect advertised deadline date
  const advertisedDeadline = detectDeadlineDate(raw, referenceToday);

  // 4. Extract candidate requirement lines (bullets or sentences mentioning durations/docs)
  const bulletLines = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*•–—]\s*/, '').replace(/^\d+[.)]\s*/, '').trim())
    .filter((l) => l.length >= 10 && l.length <= 260);

  const taskKeywords =
    /\b(transcript|recommendation|letter|reference|endorsement|approval|signature|statement|essay|passport|visa|photo|police|verification|biometric|appointment|budget|abstract|camera[- ]ready|co-?author|review|bill|receipt|physician|doctor|claim|score|test|submit|submission|upload|portal|form|certificate|notarization|notarize|translation|affidavit|insurance|itinerary|assemble|assembly)\b/i;

  const durationRegex =
    /\b(?:takes?|allow|needs?|requires?|approx\.?|approximately|about|up to|at least|processing(?: time)?(?: is| takes)?)?\s*(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|fifteen|twenty|thirty)\s*(business\s+|working\s+)?(days?|weeks?|months?)\b/i;

  const tasks = [];
  const seenTitles = new Set();

  for (const line of bulletLines) {
    // Skip headline, closing date meta lines, or generic closing advice
    if (/^(application portal closes|deadline|closes|due date|cycle):/i.test(line)) continue;
    if (/^please\s+(submit|note|ensure|make sure|contact|apply)\b/i.test(line)) continue;
    if (line === firstLine && !durationRegex.test(line)) continue;

    const hasKeyword = taskKeywords.test(line);
    const durMatch = line.match(durationRegex);
    if (!hasKeyword && !durMatch) continue;

    let durationDays = 3;
    if (durMatch) {
      const numRaw = durMatch[1].toLowerCase();
      const base = WORD_NUMBERS[numRaw] ?? (Number(numRaw) || 3);
      const unit = durMatch[3].toLowerCase();
      if (unit.startsWith('week')) durationDays = base * 7;
      else if (unit.startsWith('month')) durationDays = base * 30;
      else durationDays = base;
    }

    // Build concise task label
    const cleanTitle = summarizeTaskTitle(line);
    const key = cleanTitle.toLowerCase();
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);

    const category = classifyCategory(line);
    tasks.push({
      id: `local-${tasks.length + 1}`,
      title: cleanTitle,
      category,
      durationDays,
      dependsOn: [],
      confirmed: false,
      _rawLine: line,
      note: line.length > 140 ? `${line.slice(0, 137)}…` : line,
    });
  }

  // Fallback starter step if no bullet matched
  if (tasks.length === 0) {
    tasks.push(
      {
        id: 'local-1',
        title: 'Gather supporting documents',
        category: 'document',
        durationDays: 5,
        dependsOn: [],
        confirmed: false,
        note: 'Default placeholder — edit duration and add steps.',
      },
      {
        id: 'local-2',
        title: 'Final submission & verification',
        category: 'submission',
        durationDays: 1,
        dependsOn: ['local-1'],
        confirmed: false,
        note: 'Submit ahead of closing date.',
      }
    );
  }

  // 5. Infer dependency relationships ("A must be obtained before B can be requested")
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    const lineLower = (task._rawLine || task.note || '').toLowerCase();

    // Explicit "before ... can be requested" or "after obtaining ..."
    const beforeMatch = lineLower.match(/([a-z\s]+?)\s+must be\s+(?:obtained|completed|approved|signed|received)\s+before\s+([a-z\s]+?)(?:\s+can|\s+is|\.)/);
    if (beforeMatch) {
      const prereqPhrase = beforeMatch[1].replace(/.*(?:note:|that|the)\s+/g, '').trim();
      const targetPhrase = beforeMatch[2].trim();
      const prereq = findMatchingTask(tasks, prereqPhrase);
      const target = findMatchingTask(tasks, targetPhrase) || task;
      if (prereq && target && prereq.id !== target.id && !target.dependsOn.includes(prereq.id)) {
        target.dependsOn.push(prereq.id);
      }
    }

    // If task mentions "requires <other>"
    const reqMatch = lineLower.match(/(?:requires?|depends on|after)\s+(?:the\s+|a\s+|verified\s+)?([a-z\s]{4,40})/);
    if (reqMatch) {
      const prereq = findMatchingTask(tasks, reqMatch[1].trim());
      if (prereq && prereq.id !== task.id && !task.dependsOn.includes(prereq.id)) {
        task.dependsOn.push(prereq.id);
      }
    }
  }

  // Wire prep/assembly tasks to depend on independent documents/endorsements
  const docIds = tasks
    .filter((t) => t.category === 'document' || t.category === 'endorsement')
    .map((t) => t.id);

  // Exclude docs that are already depended on by another doc (so prep waits on leaves)
  const usedAsDep = new Set(tasks.flatMap((t) => t.dependsOn));
  const leafDocs = docIds.filter((id) => !usedAsDep.has(id));

  for (const t of tasks) {
    if (t.category === 'prep' && t.dependsOn.length === 0 && leafDocs.length > 0) {
      t.dependsOn = [...leafDocs];
    }
  }

  // Wire submission tasks to depend on prep (or leaf docs)
  const prepIds = tasks.filter((t) => t.category === 'prep').map((t) => t.id);
  const submitTasks = tasks.filter((t) => t.category === 'submission');
  for (const st of submitTasks) {
    if (st.dependsOn.length === 0) {
      const prereqs = prepIds.length > 0 ? prepIds : leafDocs;
      st.dependsOn = prereqs.filter((id) => id !== st.id);
    }
  }

  return normalizeExtractedPlan(
    {
      title,
      advertisedDeadline,
      bufferDays: 4,
      businessDaysOnly,
      tasks,
    },
    title
  );
}

function summarizeTaskTitle(line) {
  let clean = line
    .replace(/\([^)]*\)/g, '') // strip parenthetical duration details
    .replace(/\bnote:.*$/i, '')
    .replace(/^(an?|the)\s+/i, '')
    .replace(/\s+[.,;:]+/g, '')
    .replace(/[.,;:\s]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (clean.length > 56) {
    clean = `${clean.slice(0, 54).trim()}…`;
  }
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function classifyCategory(line) {
  const l = line.toLowerCase();
  if (/\b(submit|submission|upload|portal receipt|file claim|apply online)\b/.test(l)) {
    return 'submission';
  }
  if (/\b(endorsement|approval|sign-?off|chair|committee|verify|verification|review|physician|police)\b/.test(l)) {
    return 'endorsement';
  }
  if (/\b(essay|statement|assemble|assembly|draft|polish|cv|proofread|scan|prepare|itinerary)\b/.test(l)) {
    return 'prep';
  }
  if (/\b(photo|abstract|register|budget|prerequisite|eligibility)\b/.test(l)) {
    return 'prerequisite';
  }
  return 'document';
}

function findMatchingTask(tasks, phrase) {
  const tokens = phrase
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !['official', 'must', 'with', 'from', 'that', 'this', 'your'].includes(w));
  if (tokens.length === 0) return null;
  let best = null;
  let bestScore = 0;
  for (const t of tasks) {
    const titleLower = t.title.toLowerCase();
    const score = tokens.reduce((acc, tok) => acc + (titleLower.includes(tok) ? 1 : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

function detectDeadlineDate(raw, referenceToday) {
  // Prefer ISO YYYY-MM-DD
  const isoMatch = raw.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoMatch) return isoMatch[1];

  const ref = parseISODate(referenceToday) || new Date();

  // Month DD(, YYYY)
  const monthRegex =
    /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(20\d{2}))?\b/i;
  const m1 = raw.match(monthRegex);
  if (m1) {
    const month = MONTHS[m1[1].toLowerCase()];
    const day = Number(m1[2]);
    let year = m1[3] ? Number(m1[3]) : ref.getFullYear();
    const dt = new Date(year, month, day);
    if (!m1[3] && dt < ref) {
      dt.setFullYear(year + 1);
    }
    return toISODate(dt);
  }

  // DD Month (YYYY)
  const dayMonthRegex =
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.?(?:,?\s*(20\d{2}))?\b/i;
  const m2 = raw.match(dayMonthRegex);
  if (m2) {
    const day = Number(m2[1]);
    const month = MONTHS[m2[2].toLowerCase()];
    let year = m2[3] ? Number(m2[3]) : ref.getFullYear();
    const dt = new Date(year, month, day);
    if (!m2[3] && dt < ref) {
      dt.setFullYear(year + 1);
    }
    return toISODate(dt);
  }

  return null;
}
