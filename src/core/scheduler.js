import { subtractDays, diffCalendarDays, parseISODate } from './dateUtils.js';

/**
 * Deterministic backward-scheduling DAG / critical-path engine.
 *
 * Semantics:
 * - If task B lists task A in `dependsOn`, then A must FINISH before B can START.
 * - Backward pass anchors the terminal tasks (no dependents) at `comfortableDeadline`.
 * - Each task's latest finish = min(latest start of all dependents) or `comfortableDeadline`.
 * - Each task's latest start = subtractDays(latestFinish, durationDays, businessOnly).
 */
export function computeSchedule(plan, referenceToday) {
  const advertisedDeadline = plan.advertisedDeadline;
  const bufferDays = Math.max(0, Math.round(Number(plan.bufferDays) || 0));
  const businessOnly = Boolean(plan.businessDaysOnly);
  const rawTasks = Array.isArray(plan.tasks) ? plan.tasks : [];

  const comfortableDeadline = subtractDays(advertisedDeadline, bufferDays, businessOnly);

  if (!parseISODate(advertisedDeadline)) {
    return {
      valid: false,
      advertisedDeadline,
      comfortableDeadline: null,
      lastSupportRequestDate: null,
      lastSafeStartDate: null,
      daysRemaining: null,
      totalLeadDays: 0,
      scheduledTasks: [],
      criticalPathIds: [],
      criticalPathTasks: [],
      hasCycle: false,
      cycleIds: [],
      alerts: [
        {
          level: 'urgent',
          message: 'Please set a valid advertised deadline date to compute your backward schedule.',
        },
      ],
    };
  }

  const taskMap = new Map();
  rawTasks.forEach((t) => {
    taskMap.set(t.id, {
      ...t,
      durationDays: Math.max(0, Math.round(Number(t.durationDays) || 0)),
      dependsOn: Array.isArray(t.dependsOn) ? [...new Set(t.dependsOn)] : [],
    });
  });

  // Keep only dependencies referencing existing tasks and not self
  for (const task of taskMap.values()) {
    task.dependsOn = task.dependsOn.filter((depId) => depId !== task.id && taskMap.has(depId));
  }

  // Build dependents adjacency list: depId -> [childIds that wait on depId]
  const dependents = new Map();
  for (const id of taskMap.keys()) dependents.set(id, []);
  for (const task of taskMap.values()) {
    for (const depId of task.dependsOn) {
      dependents.get(depId).push(task.id);
    }
  }

  // Cycle detection via DFS coloring
  const color = new Map(); // 0=unvisited, 1=visiting, 2=visited
  const cycleSet = new Set();

  function dfsCycle(id) {
    color.set(id, 1);
    for (const depId of taskMap.get(id).dependsOn) {
      const c = color.get(depId) || 0;
      if (c === 1) {
        cycleSet.add(id);
        cycleSet.add(depId);
      } else if (c === 0) {
        dfsCycle(depId);
      }
    }
    color.set(id, 2);
  }

  for (const id of taskMap.keys()) {
    if ((color.get(id) || 0) === 0) dfsCycle(id);
  }

  const hasCycle = cycleSet.size > 0;

  // Backward pass using memoized offset in days from comfortableDeadline
  // offsetFinish(id) = max(offsetStart(child)) across children, or 0 if terminal
  // offsetStart(id) = offsetFinish(id) + durationDays
  const finishOffset = new Map();
  const startOffset = new Map();
  const visiting = new Set();

  function computeOffsets(id) {
    if (startOffset.has(id)) return startOffset.get(id);
    if (visiting.has(id)) return 0; // Guard against cycle
    visiting.add(id);

    const kids = dependents.get(id) || [];
    let maxChildStart = 0;
    for (const kidId of kids) {
      const kidStart = computeOffsets(kidId);
      if (kidStart > maxChildStart) maxChildStart = kidStart;
    }

    const duration = taskMap.get(id).durationDays;
    finishOffset.set(id, maxChildStart);
    startOffset.set(id, maxChildStart + duration);
    visiting.delete(id);
    return maxChildStart + duration;
  }

  for (const id of taskMap.keys()) computeOffsets(id);

  // Determine critical path offset (maximum startOffset)
  let totalLeadUnits = 0;
  for (const val of startOffset.values()) {
    if (val > totalLeadUnits) totalLeadUnits = val;
  }

  // Forward pass (relative to earliest start = -totalLeadUnits) to compute slack
  const earliestStartFromRoot = new Map();
  const earliestFinishFromRoot = new Map();
  const fwdVisiting = new Set();

  function computeForward(id) {
    if (earliestFinishFromRoot.has(id)) return earliestFinishFromRoot.get(id);
    if (fwdVisiting.has(id)) return 0;
    fwdVisiting.add(id);

    const deps = taskMap.get(id).dependsOn;
    let maxDepFinish = 0;
    for (const depId of deps) {
      const df = computeForward(depId);
      if (df > maxDepFinish) maxDepFinish = df;
    }

    const dur = taskMap.get(id).durationDays;
    earliestStartFromRoot.set(id, maxDepFinish);
    earliestFinishFromRoot.set(id, maxDepFinish + dur);
    fwdVisiting.delete(id);
    return maxDepFinish + dur;
  }

  for (const id of taskMap.keys()) computeForward(id);

  const scheduledTasks = [];
  for (const task of taskMap.values()) {
    const fOff = finishOffset.get(task.id) || 0;
    const sOff = startOffset.get(task.id) || 0;
    const finishBy = subtractDays(comfortableDeadline, fOff, businessOnly);
    const startBy = subtractDays(comfortableDeadline, sOff, businessOnly);

    const latestStartFromRoot = totalLeadUnits - sOff;
    const slackDays = Math.max(0, latestStartFromRoot - (earliestStartFromRoot.get(task.id) || 0));
    const isCritical = !hasCycle && slackDays === 0 && totalLeadUnits > 0;

    scheduledTasks.push({
      ...task,
      startBy,
      finishBy,
      startOffset: sOff,
      finishOffset: fOff,
      slackDays,
      isCritical,
      inCycle: cycleSet.has(task.id),
      dependentCount: (dependents.get(task.id) || []).length,
    });
  }

  // Order scheduled tasks chronologically by startBy, then critical first, then title
  scheduledTasks.sort((a, b) => {
    const cmp = a.startBy.localeCompare(b.startBy);
    if (cmp !== 0) return cmp;
    if (a.isCritical !== b.isCritical) return a.isCritical ? -1 : 1;
    return a.title.localeCompare(b.title);
  });

  // Extract a single clean critical path chain ordered from earliest task to final task
  const criticalPathTasks = [];
  const criticalSet = new Set(scheduledTasks.filter((t) => t.isCritical).map((t) => t.id));
  if (!hasCycle && criticalSet.size > 0) {
    // Pick root critical task with max startOffset
    let current = scheduledTasks
      .filter((t) => t.isCritical && t.dependsOn.filter((d) => criticalSet.has(d)).length === 0)
      .sort((a, b) => b.startOffset - a.startOffset)[0];

    const visitedChain = new Set();
    while (current && !visitedChain.has(current.id)) {
      visitedChain.add(current.id);
      criticalPathTasks.push(current);
      const nextCandidates = (dependents.get(current.id) || [])
        .filter((cid) => criticalSet.has(cid))
        .map((cid) => scheduledTasks.find((t) => t.id === cid))
        .filter(Boolean)
        .filter((t) => t.finishOffset + t.durationDays === current.finishOffset);

      if (nextCandidates.length > 0) {
        current = nextCandidates.sort((a, b) => b.durationDays - a.durationDays)[0];
      } else {
        // Fallback: any dependent on critical path whose finish aligns
        const anyNext = (dependents.get(current.id) || [])
          .filter((cid) => criticalSet.has(cid))
          .map((cid) => scheduledTasks.find((t) => t.id === cid))
          .filter(Boolean)
          .sort((a, b) => b.startOffset - a.startOffset)[0];
        current = anyNext || null;
      }
    }
  }

  // Key milestone dates
  const lastSafeStartDate =
    scheduledTasks.length > 0
      ? scheduledTasks.reduce((min, t) => (t.startBy < min ? t.startBy : min), comfortableDeadline)
      : comfortableDeadline;

  const supportTasks = scheduledTasks.filter(
    (t) =>
      t.category === 'document' ||
      t.category === 'endorsement' ||
      t.category === 'prerequisite'
  );
  const lastSupportRequestDate =
    supportTasks.length > 0
      ? supportTasks.reduce((max, t) => (t.startBy > max ? t.startBy : max), supportTasks[0].startBy)
      : lastSafeStartDate;

  const daysRemaining = referenceToday
    ? diffCalendarDays(referenceToday, lastSafeStartDate)
    : null;
  const totalCalendarLeadDays = diffCalendarDays(lastSafeStartDate, advertisedDeadline);

  // Build actionable schedule alerts
  const alerts = [];
  if (hasCycle) {
    alerts.push({
      level: 'urgent',
      message:
        'Circular dependency detected between steps. Remove a dependency link so dates can calculate cleanly.',
    });
  }

  if (daysRemaining !== null) {
    if (daysRemaining < 0) {
      alerts.push({
        level: 'urgent',
        message: `Your last safe start date passed ${Math.abs(daysRemaining)} day${Math.abs(daysRemaining) === 1 ? '' : 's'} ago. You may need to expedite requests, shorten the buffer, or contact the issuer for flexibility.`,
      });
    } else if (daysRemaining === 0) {
      alerts.push({
        level: 'urgent',
        message: 'Today is the last safe day to begin the critical chain without eating into your buffer.',
      });
    } else if (daysRemaining <= 3) {
      alerts.push({
        level: 'warn',
        message: `Only ${daysRemaining} day${daysRemaining === 1 ? '' : 's'} left before you must initiate the earliest prerequisite step.`,
      });
    }
  }

  const unconfirmed = scheduledTasks.filter((t) => !t.confirmed);
  if (unconfirmed.length > 0) {
    alerts.push({
      level: 'warn',
      message: `${unconfirmed.length} processing-time estimate${unconfirmed.length === 1 ? ' is' : 's are'} still unconfirmed. Click “Estimate” chips to verify actual turnaround times.`,
    });
  } else if (scheduledTasks.length > 0 && !hasCycle) {
    alerts.push({
      level: 'safe',
      message: 'All processing-time estimates are confirmed by you.',
    });
  }

  if (businessOnly) {
    alerts.push({
      level: 'info',
      message: 'Business-days mode is active: weekends (Sat/Sun) are skipped when counting turnaround times. Public holidays are not excluded automatically.',
    });
  }

  return {
    valid: true,
    advertisedDeadline,
    comfortableDeadline,
    lastSupportRequestDate,
    lastSafeStartDate,
    daysRemaining,
    totalLeadDays: totalCalendarLeadDays,
    scheduledTasks,
    criticalPathIds: [...criticalSet],
    criticalPathTasks,
    hasCycle,
    cycleIds: [...cycleSet],
    alerts,
  };
}

/**
 * Check whether adding `newDepId` as a prerequisite of `taskId` would create a cycle.
 */
export function wouldCreateCycle(tasks, taskId, newDepId) {
  if (taskId === newDepId) return true;
  const map = new Map(tasks.map((t) => [t.id, t.dependsOn || []]));
  const stack = [newDepId];
  const seen = new Set();
  while (stack.length > 0) {
    const curr = stack.pop();
    if (curr === taskId) return true;
    if (seen.has(curr)) continue;
    seen.add(curr);
    for (const next of map.get(curr) || []) {
      stack.push(next);
    }
  }
  return false;
}
