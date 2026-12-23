/**
 * Unified JSON schema, prompt, and normalizer for all extraction providers
 * (Local Rules, Browser AI, Ollama / Local Server, Cloud LLM APIs).
 */

const VALID_CATEGORIES = new Set([
  'prerequisite',
  'document',
  'endorsement',
  'prep',
  'submission',
]);

export const EXTRACTION_SYSTEM_PROMPT = `You extract deadline requirements and dependencies from announcements, emails, PDFs, or screenshots.
Return ONLY valid JSON matching this exact schema (no markdown commentary):
{
  "title": "Short descriptive name for the deadline",
  "advertisedDeadline": "YYYY-MM-DD or null",
  "bufferDays": 4,
  "businessDaysOnly": false,
  "tasks": [
    {
      "id": "slug-1",
      "title": "Short action or document name",
      "category": "prerequisite | document | endorsement | prep | submission",
      "durationDays": 5,
      "dependsOn": ["id-of-prerequisite-task"],
      "confirmed": false,
      "note": "Brief rationale or quote explaining duration/dependency"
    }
  ]
}
Rules:
1. Extract every required document, endorsement, review, prerequisite, prep step, and final submission.
2. Convert written numbers ("seven days", "two weeks") to integer days.
3. Set "businessDaysOnly": true only if the text explicitly specifies working/business days.
4. Capture sequential dependencies carefully: if B requires A first ("A must be obtained before B can be requested"), put A's id in B.dependsOn.
5. Do NOT invent circular dependencies.
6. Set "confirmed": false for all extracted estimates so the user can review and confirm them.
7. If no final deadline year is specified, infer the next upcoming occurrence of that date relative to the current date.`;

export function buildExtractionUserPrompt(text, todayISO) {
  return `Current date: ${todayISO}\n\nAnalyze the following announcement and extract the structured deadline JSON:\n\n"""\n${String(text || '').slice(0, 14000)}\n"""`;
}

/**
 * Extract the first JSON object from an arbitrary LLM response string.
 */
export function extractJSONFromText(raw) {
  if (raw && typeof raw === 'object') return raw;
  const text = String(raw || '').trim();
  if (!text) throw new Error('Provider returned an empty response.');

  // Strip ```json ... ``` fences if present
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;

  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error('Could not parse valid JSON from provider output.');
  }
}

function slugifyId(str, idx) {
  const base = String(str || `step-${idx + 1}`)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
  return base || `step-${idx + 1}`;
}

/**
 * Normalize and sanitize any extracted plan object into a safe shape.
 */
export function normalizeExtractedPlan(rawObj, fallbackTitle = 'Extracted Deadline') {
  const obj = rawObj && typeof rawObj === 'object' ? rawObj : {};
  const tasksIn = Array.isArray(obj.tasks) ? obj.tasks : [];

  const idMap = new Map();
  const usedIds = new Set();

  const preliminary = tasksIn.map((item, idx) => {
    const rawId = item?.id ? String(item.id) : slugifyId(item?.title, idx);
    let finalId = slugifyId(rawId, idx);
    while (usedIds.has(finalId)) {
      finalId = `${finalId}-${idx + 1}`;
    }
    usedIds.add(finalId);
    if (item?.id) idMap.set(String(item.id), finalId);
    idMap.set(finalId, finalId);

    const cat = String(item?.category || 'document').toLowerCase();
    const duration = Math.max(1, Math.min(365, Math.round(Number(item?.durationDays) || 1)));

    return {
      id: finalId,
      title: String(item?.title || `Step ${idx + 1}`).trim(),
      category: VALID_CATEGORIES.has(cat) ? cat : 'document',
      durationDays: duration,
      rawDependsOn: Array.isArray(item?.dependsOn) ? item.dependsOn.map(String) : [],
      confirmed: Boolean(item?.confirmed),
      note: item?.note ? String(item.note).trim() : '',
    };
  });

  // Resolve dependency references cleanly (by id or fuzzy title match)
  const titleToId = new Map(preliminary.map((t) => [t.title.toLowerCase(), t.id]));
  const tasks = preliminary.map((t) => {
    const resolved = [];
    for (const ref of t.rawDependsOn) {
      let target = idMap.get(ref) || titleToId.get(ref.toLowerCase());
      if (!target) {
        const lower = ref.toLowerCase();
        const match = preliminary.find((cand) => cand.title.toLowerCase().includes(lower));
        if (match) target = match.id;
      }
      if (target && target !== t.id && !resolved.includes(target)) {
        resolved.push(target);
      }
    }
    return {
      id: t.id,
      title: t.title,
      category: t.category,
      durationDays: t.durationDays,
      dependsOn: resolved,
      confirmed: false,
      note: t.note,
    };
  });

  const validDate =
    typeof obj.advertisedDeadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.advertisedDeadline)
      ? obj.advertisedDeadline
      : null;

  return {
    title: String(obj.title || fallbackTitle).trim() || fallbackTitle,
    advertisedDeadline: validDate,
    bufferDays:
      Number.isFinite(Number(obj.bufferDays)) && Number(obj.bufferDays) >= 0
        ? Math.min(60, Math.round(Number(obj.bufferDays)))
        : 4,
    businessDaysOnly: Boolean(obj.businessDaysOnly),
    tasks,
  };
}
