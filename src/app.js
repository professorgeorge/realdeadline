import { computeSchedule, wouldCreateCycle } from './core/scheduler.js';
import { createTemplates, TASK_CATEGORIES, SAMPLE_ANNOUNCEMENT } from './core/templates.js';
import { todayISO, formatShortDate, formatFullDate, formatWeekdayShort } from './core/dateUtils.js';
import { generateICS, triggerDownload } from './core/export.js';
import { readUploadedFile } from './ai/fileReader.js';
import {
  DEFAULT_AI_CONFIG,
  CLOUD_VENDOR_DEFAULTS,
  describeActiveProvider,
  detectBrowserAICapabilities,
  detectLocalModels,
  extractPlan,
} from './ai/providers.js';
import { renderTimelineSVG } from './ui/timeline.js';

const STORAGE_KEY_PLANS = 'realdeadline_plans_v1';
const STORAGE_KEY_ACTIVE = 'realdeadline_active_id_v1';
const STORAGE_KEY_AI = 'realdeadline_ai_config_v1';

const templates = createTemplates();

const state = {
  plans: [],
  activePlanId: null,
  referenceToday: todayISO(),
  aiConfig: structuredClone(DEFAULT_AI_CONFIG),
  attachedFile: null, // { name, text, imageDataUrl }
  pendingReview: null, // { plan, providerUsed, fallbackUsed, fallbackReason }
  focusedTaskId: null,
  saveTimer: null,
};

const els = {};

function $(id) {
  return document.getElementById(id);
}

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function generateId(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function getActivePlan() {
  return state.plans.find((p) => p.id === state.activePlanId) || state.plans[0];
}

function loadPersistedState() {
  try {
    const rawAI = localStorage.getItem(STORAGE_KEY_AI);
    if (rawAI) {
      const parsed = JSON.parse(rawAI);
      state.aiConfig = {
        ...structuredClone(DEFAULT_AI_CONFIG),
        ...parsed,
        browserAI: { ...DEFAULT_AI_CONFIG.browserAI, ...(parsed.browserAI || {}) },
        ollama: { ...DEFAULT_AI_CONFIG.ollama, ...(parsed.ollama || {}) },
        cloud: { ...DEFAULT_AI_CONFIG.cloud, ...(parsed.cloud || {}) },
      };
    }
  } catch {
    state.aiConfig = structuredClone(DEFAULT_AI_CONFIG);
  }

  try {
    const rawPlans = localStorage.getItem(STORAGE_KEY_PLANS);
    if (rawPlans) {
      const parsed = JSON.parse(rawPlans);
      if (Array.isArray(parsed) && parsed.length > 0) {
        state.plans = parsed;
      }
    }
  } catch {
    state.plans = [];
  }

  if (state.plans.length === 0) {
    const starter = cloneTemplate(templates[0]);
    state.plans = [starter];
  }

  const savedActive = localStorage.getItem(STORAGE_KEY_ACTIVE);
  state.activePlanId =
    savedActive && state.plans.some((p) => p.id === savedActive)
      ? savedActive
      : state.plans[0].id;
}

function persistPlans() {
  try {
    localStorage.setItem(STORAGE_KEY_PLANS, JSON.stringify(state.plans));
    localStorage.setItem(STORAGE_KEY_ACTIVE, state.activePlanId || '');
    if (els.saveIndicator) {
      els.saveIndicator.textContent = 'Saved locally';
    }
  } catch {
    if (els.saveIndicator) {
      els.saveIndicator.textContent = 'Storage full';
    }
  }
}

function scheduleSave() {
  if (els.saveIndicator) els.saveIndicator.textContent = 'Saving…';
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(persistPlans, 220);
}

function persistAIConfig() {
  try {
    localStorage.setItem(STORAGE_KEY_AI, JSON.stringify(state.aiConfig));
  } catch {
    // Ignore storage quota errors
  }
}

function cloneTemplate(tpl) {
  return {
    id: generateId('plan'),
    templateId: tpl.id,
    title: tpl.title,
    advertisedDeadline: tpl.advertisedDeadline,
    bufferDays: tpl.bufferDays,
    businessDaysOnly: tpl.businessDaysOnly,
    tasks: tpl.tasks.map((t) => ({
      ...t,
      dependsOn: [...(t.dependsOn || [])],
    })),
  };
}

function showToast(message) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  els.toastRegion.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.2s ease';
    setTimeout(() => toast.remove(), 220);
  }, 2800);
}

/* ---------- Rendering ---------- */

function renderAll() {
  const plan = getActivePlan();
  if (!plan) return;

  renderCaseSelector();
  renderHeaderControls(plan);
  renderTemplateChips(plan);
  renderAIStatusPill();

  const schedule = computeSchedule(plan, state.referenceToday);
  renderVerdictAndSummary(plan, schedule);
  renderTaskList(plan, schedule);
  renderTimelineSVG(els.timelineContainer, schedule, state.referenceToday, (taskId) => {
    state.focusedTaskId = taskId;
    const card = els.taskList.querySelector(`[data-task-id="${CSS.escape(taskId)}"]`);
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      els.taskList.querySelectorAll('.task-card').forEach((el) => el.classList.remove('is-focused'));
      card.classList.add('is-focused');
      setTimeout(() => card.classList.remove('is-focused'), 1800);
    }
  });
  renderAlertsAndCriticalChain(schedule);
}

function renderCaseSelector() {
  els.caseSelector.innerHTML = state.plans
    .map(
      (p) =>
        `<option value="${escapeHTML(p.id)}" ${p.id === state.activePlanId ? 'selected' : ''}>${escapeHTML(p.title || 'Untitled deadline')}</option>`
    )
    .join('');
}

function renderHeaderControls(plan) {
  if (document.activeElement !== els.titleInput) {
    els.titleInput.value = plan.title || '';
  }
  els.advertisedDateInput.value = plan.advertisedDeadline || '';
  els.bufferDaysInput.value = String(plan.bufferDays ?? 4);
  els.businessDaysInput.checked = Boolean(plan.businessDaysOnly);
  els.referenceTodayInput.value = state.referenceToday;
}

function renderTemplateChips(plan) {
  els.templateChips.innerHTML = templates
    .map(
      (tpl) =>
        `<button type="button" class="template-chip ${plan.templateId === tpl.id ? 'is-active' : ''}" data-template-id="${escapeHTML(tpl.id)}">${escapeHTML(tpl.label)}</button>`
    )
    .join('');

  els.templateChips.querySelectorAll('.template-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tpl = templates.find((t) => t.id === btn.dataset.templateId);
      if (!tpl) return;
      const newPlan = cloneTemplate(tpl);
      state.plans.unshift(newPlan);
      state.activePlanId = newPlan.id;
      setIntakeStatus('', '');
      persistPlans();
      renderAll();
      showToast(`Loaded ${tpl.label} template`);
    });
  });
}

function renderAIStatusPill() {
  const active = state.aiConfig.activeProvider;
  els.aiStatusLabel.textContent = describeActiveProvider(state.aiConfig);
  els.aiStatusDot.className = 'ai-dot';
  if (active === 'local-rules') {
    // green
  } else if (active === 'cloud-api' && !state.aiConfig.cloud.apiKey) {
    els.aiStatusDot.classList.add('is-warn');
  } else {
    els.aiStatusDot.classList.add('is-ai');
  }
}

function renderVerdictAndSummary(plan, schedule) {
  if (!schedule.valid) {
    els.verdictStartDate.textContent = 'Set a date';
    els.verdictRemainingBadge.textContent = '—';
    els.verdictRemainingBadge.className = 'verdict-badge is-warn';
    els.verdictExplainer.textContent =
      'Enter an advertised closing date above to calculate your real starting deadline.';
    els.summaryTableBody.innerHTML = '';
    els.timelineSpanLabel.textContent = '';
    return;
  }

  els.verdictStartDate.textContent = formatShortDate(schedule.lastSafeStartDate);
  const wd = formatWeekdayShort(schedule.lastSafeStartDate);
  const diff = schedule.daysRemaining;

  let badgeText = '';
  let badgeClass = 'is-safe';
  let remainingRowClass = 'row-safe';
  let remainingText = '';

  if (diff < 0) {
    const abs = Math.abs(diff);
    badgeText = `${abs}d overdue`;
    badgeClass = 'is-urgent';
    remainingRowClass = 'row-urgent';
    remainingText = `Overdue by ${abs} day${abs === 1 ? '' : 's'}`;
  } else if (diff === 0) {
    badgeText = 'Act today';
    badgeClass = 'is-urgent';
    remainingRowClass = 'row-urgent';
    remainingText = 'Today (0 days left)';
  } else if (diff <= 3) {
    badgeText = `${diff} day${diff === 1 ? '' : 's'} left`;
    badgeClass = 'is-warn';
    remainingRowClass = 'row-warn';
    remainingText = `${diff} day${diff === 1 ? '' : 's'}`;
  } else {
    badgeText = `${diff} days left`;
    badgeClass = 'is-safe';
    remainingRowClass = 'row-safe';
    remainingText = `${diff} days`;
  }

  els.verdictRemainingBadge.textContent = badgeText;
  els.verdictRemainingBadge.className = `verdict-badge ${badgeClass}`;

  const unitLabel = plan.businessDaysOnly ? 'business-day' : 'calendar-day';
  els.verdictExplainer.textContent = `${wd}, ${formatFullDate(schedule.lastSafeStartDate)} — ${schedule.totalLeadDays} days before the official close using ${unitLabel} scheduling and a ${plan.bufferDays}-day buffer.`;

  els.timelineSpanLabel.textContent = `${formatShortDate(schedule.lastSafeStartDate)} → ${formatShortDate(schedule.advertisedDeadline)} (${schedule.totalLeadDays}d span)`;

  const rows = [
    {
      label: 'Advertised deadline',
      date: formatShortDate(schedule.advertisedDeadline),
      note: 'Official close',
      cls: '',
    },
    {
      label: 'Last comfortable submission',
      date: formatShortDate(schedule.comfortableDeadline),
      note: plan.bufferDays > 0 ? `−${plan.bufferDays}d safety buffer` : 'No buffer',
      cls: '',
    },
    {
      label: 'Last day to request supporting documents',
      date: formatShortDate(schedule.lastSupportRequestDate),
      note: 'Latest doc/endorsement start',
      cls: '',
    },
    {
      label: 'Last safe day to begin',
      date: formatShortDate(schedule.lastSafeStartDate),
      note: 'Start of critical chain',
      cls: 'row-highlight',
    },
    {
      label: 'Time remaining to act',
      date: remainingText,
      note: `Relative to ${formatShortDate(state.referenceToday)}`,
      cls: remainingRowClass,
    },
  ];

  els.summaryTableBody.innerHTML = rows
    .map(
      (r) => `
      <tr class="${r.cls}">
        <td>${escapeHTML(r.label)}</td>
        <td class="date-cell">${escapeHTML(r.date)}</td>
        <td class="note-cell">${escapeHTML(r.note)}</td>
      </tr>`
    )
    .join('');
}

function renderTaskList(plan, schedule) {
  const tasks = schedule.scheduledTasks;
  els.taskCountBadge.textContent = String(tasks.length);

  if (tasks.length === 0) {
    els.taskList.innerHTML = '';
    els.tasksEmpty.hidden = false;
    return;
  }

  els.tasksEmpty.hidden = true;
  const taskById = new Map(plan.tasks.map((t) => [t.id, t]));

  els.taskList.innerHTML = tasks
    .map((t) => {
      const catOptions = TASK_CATEGORIES.map(
        (c) =>
          `<option value="${c.id}" ${t.category === c.id ? 'selected' : ''}>${escapeHTML(c.label)}</option>`
      ).join('');

      const depChips = (t.dependsOn || [])
        .map((depId) => {
          const dep = taskById.get(depId);
          if (!dep) return '';
          return `<span class="dep-chip">${escapeHTML(dep.title)} <button type="button" data-action="remove-dep" data-task-id="${escapeHTML(t.id)}" data-dep-id="${escapeHTML(depId)}" aria-label="Remove prerequisite">&times;</button></span>`;
        })
        .join('');

      const availableDeps = plan.tasks.filter(
        (cand) =>
          cand.id !== t.id &&
          !(t.dependsOn || []).includes(cand.id) &&
          !wouldCreateCycle(plan.tasks, t.id, cand.id)
      );

      const addDepSelect =
        availableDeps.length > 0
          ? `<select class="dep-add-select" data-action="add-dep" data-task-id="${escapeHTML(t.id)}" aria-label="Add prerequisite">
              <option value="">+ Needs prerequisite…</option>
              ${availableDeps.map((cand) => `<option value="${escapeHTML(cand.id)}">${escapeHTML(cand.title)}</option>`).join('')}
            </select>`
          : '';

      return `
        <article class="task-card ${t.isCritical ? 'is-critical' : ''} ${state.focusedTaskId === t.id ? 'is-focused' : ''}" data-task-id="${escapeHTML(t.id)}" role="listitem">
          <div class="task-row-top">
            <input type="text" class="task-title-input" value="${escapeHTML(t.title)}" data-action="edit-title" data-task-id="${escapeHTML(t.id)}" aria-label="Requirement title" />
            ${t.isCritical ? '<span class="critical-tag">Critical</span>' : ''}
            <span class="task-dates-summary">${formatShortDate(t.startBy)} → ${formatShortDate(t.finishBy)}</span>
            <button type="button" class="task-delete-btn" data-action="delete-task" data-task-id="${escapeHTML(t.id)}" title="Remove step" aria-label="Remove step">&times;</button>
          </div>
          <div class="task-row-meta">
            <label class="mini-field">
              <select class="mini-select" data-action="edit-category" data-task-id="${escapeHTML(t.id)}" aria-label="Category">${catOptions}</select>
            </label>
            <label class="mini-field">
              <input type="number" class="mini-number" min="1" max="365" value="${t.durationDays}" data-action="edit-duration" data-task-id="${escapeHTML(t.id)}" aria-label="Duration in days" />
              <span>${plan.businessDaysOnly ? 'bus.' : ''} day${t.durationDays === 1 ? '' : 's'}</span>
            </label>
            <button type="button" class="confirm-toggle ${t.confirmed ? 'is-confirmed' : ''}" data-action="toggle-confirm" data-task-id="${escapeHTML(t.id)}">
              ${t.confirmed ? '✓ Confirmed' : 'Estimate — click to confirm'}
            </button>
          </div>
          <div class="task-deps-row">
            <span class="deps-label">After:</span>
            ${depChips}
            ${addDepSelect}
          </div>
          ${t.note ? `<p class="task-note">${escapeHTML(t.note)}</p>` : ''}
        </article>`;
    })
    .join('');

  // Bind delegated task card events
  els.taskList.querySelectorAll('[data-action]').forEach((node) => {
    const action = node.dataset.action;
    const taskId = node.dataset.taskId;
    const task = plan.tasks.find((item) => item.id === taskId);
    if (!task) return;

    if (action === 'edit-title') {
      node.addEventListener('change', () => {
        task.title = node.value.trim() || 'Untitled step';
        delete plan.templateId;
        scheduleSave();
        renderAll();
      });
    } else if (action === 'edit-category') {
      node.addEventListener('change', () => {
        task.category = node.value;
        delete plan.templateId;
        scheduleSave();
        renderAll();
      });
    } else if (action === 'edit-duration') {
      node.addEventListener('change', () => {
        task.durationDays = Math.max(1, Math.min(365, Math.round(Number(node.value) || 1)));
        delete plan.templateId;
        scheduleSave();
        renderAll();
      });
    } else if (action === 'toggle-confirm') {
      node.addEventListener('click', () => {
        task.confirmed = !task.confirmed;
        scheduleSave();
        renderAll();
      });
    } else if (action === 'delete-task') {
      node.addEventListener('click', () => {
        plan.tasks = plan.tasks.filter((item) => item.id !== taskId);
        plan.tasks.forEach((item) => {
          item.dependsOn = (item.dependsOn || []).filter((d) => d !== taskId);
        });
        delete plan.templateId;
        scheduleSave();
        renderAll();
      });
    } else if (action === 'remove-dep') {
      node.addEventListener('click', () => {
        const depId = node.dataset.depId;
        task.dependsOn = (task.dependsOn || []).filter((d) => d !== depId);
        delete plan.templateId;
        scheduleSave();
        renderAll();
      });
    } else if (action === 'add-dep') {
      node.addEventListener('change', () => {
        const depId = node.value;
        if (!depId) return;
        if (wouldCreateCycle(plan.tasks, task.id, depId)) {
          showToast('Blocked: that link would create a circular dependency.');
          node.value = '';
          return;
        }
        task.dependsOn = [...new Set([...(task.dependsOn || []), depId])];
        delete plan.templateId;
        scheduleSave();
        renderAll();
      });
    }
  });
}

function renderAlertsAndCriticalChain(schedule) {
  els.scheduleAlerts.innerHTML = schedule.alerts
    .map(
      (a) => `<div class="alert-item is-${escapeHTML(a.level)}">${escapeHTML(a.message)}</div>`
    )
    .join('');

  if (schedule.criticalPathTasks.length > 0) {
    const chain = schedule.criticalPathTasks
      .map((t) => `<span class="chain-node">${escapeHTML(t.title)} (${t.durationDays}d)</span>`)
      .join('<span class="chain-arrow" aria-hidden="true">→</span>');
    els.criticalPathChain.innerHTML = `<span class="chain-label">Critical path:</span>${chain}`;
    els.criticalPathChain.hidden = false;
  } else {
    els.criticalPathChain.hidden = true;
  }
}

/* ---------- Extraction & Review ---------- */

function setIntakeStatus(message, type = '') {
  if (!message) {
    els.intakeStatus.hidden = true;
    els.intakeStatus.textContent = '';
    els.intakeStatus.className = 'intake-status';
    return;
  }
  els.intakeStatus.hidden = false;
  els.intakeStatus.textContent = message;
  els.intakeStatus.className = `intake-status ${type ? `is-${type}` : ''}`;
}

async function handleFileSelection(file) {
  if (!file) return;
  try {
    const res = await readUploadedFile(file);
    state.attachedFile = {
      name: file.name,
      text: res.text,
      imageDataUrl: res.imageDataUrl,
    };
    els.attachedFileName.textContent = file.name;
    els.attachedFilePill.hidden = false;
    if (res.text && !els.intakeTextarea.value.trim()) {
      els.intakeTextarea.value = res.text;
    }
    setIntakeStatus(res.info, '');
  } catch (err) {
    setIntakeStatus(err?.message || 'Failed to read file.', 'error');
  }
}

async function runExtraction() {
  const text = els.intakeTextarea.value.trim() || state.attachedFile?.text || '';
  const imageDataUrl = state.attachedFile?.imageDataUrl || null;

  if (!text && !imageDataUrl) {
    setIntakeStatus('Paste an announcement, click “Try sample text”, or upload a file first.', 'error');
    return;
  }

  els.btnExtract.disabled = true;
  els.btnExtractLabel.textContent = 'Analyzing…';
  setIntakeStatus(`Running ${describeActiveProvider(state.aiConfig)}…`, '');

  try {
    const result = await extractPlan({
      text,
      imageDataUrl,
      referenceToday: state.referenceToday,
      config: state.aiConfig,
      onProgress: (msg) => setIntakeStatus(msg, ''),
    });

    state.pendingReview = result;
    if (result.fallbackUsed) {
      setIntakeStatus(
        `Fell back to Local Parser (${result.fallbackReason}). Review extracted steps below.`,
        ''
      );
    } else {
      setIntakeStatus(`Extracted ${result.plan.tasks.length} steps via ${result.providerUsed}.`, 'success');
    }
    openReviewModal(result);
  } catch (err) {
    setIntakeStatus(err?.message || 'Extraction failed.', 'error');
  } finally {
    els.btnExtract.disabled = false;
    els.btnExtractLabel.textContent = 'Analyze & Extract';
  }
}

function openReviewModal(result) {
  const { plan, providerUsed, fallbackUsed, fallbackReason } = result;
  const byId = new Map(plan.tasks.map((t) => [t.id, t]));

  const rowsHTML = plan.tasks
    .map((t) => {
      const depTags = (t.dependsOn || [])
        .map((id) => `<span class="review-dep-tag">${escapeHTML(byId.get(id)?.title || id)}</span>`)
        .join('');
      return `
        <tr>
          <td><strong>${escapeHTML(t.title)}</strong>${t.note ? `<div class="note-cell">${escapeHTML(t.note)}</div>` : ''}</td>
          <td>${escapeHTML(t.category)}</td>
          <td class="date-cell">${t.durationDays}d</td>
          <td>${depTags || '<span class="note-cell">None</span>'}</td>
        </tr>`;
    })
    .join('');

  els.reviewModalBody.innerHTML = `
    <div class="review-summary">
      <span><strong>Title:</strong> ${escapeHTML(plan.title)}</span>
      <span><strong>Deadline:</strong> ${plan.advertisedDeadline ? escapeHTML(formatShortDate(plan.advertisedDeadline)) : 'Not detected (keep current)'}</span>
      <span><strong>Mode:</strong> ${plan.businessDaysOnly ? 'Business days' : 'Calendar days'}</span>
      <span><strong>Buffer:</strong> ${plan.bufferDays}d</span>
    </div>
    ${
      fallbackUsed
        ? `<div class="alert-item is-warn" style="margin-bottom:12px;">Primary provider unavailable (${escapeHTML(fallbackReason)}). Showing offline Local Parser result.</div>`
        : ''
    }
    <table class="review-table">
      <thead>
        <tr>
          <th>Requirement</th>
          <th>Type</th>
          <th>Est. Time</th>
          <th>Depends on</th>
        </tr>
      </thead>
      <tbody>${rowsHTML}</tbody>
    </table>
  `;

  els.reviewProviderBadge.textContent = `Source: ${providerUsed} • All estimates start unconfirmed`;
  els.reviewModalBackdrop.hidden = false;
}

function closeReviewModal() {
  els.reviewModalBackdrop.hidden = true;
  state.pendingReview = null;
}

function applyReviewedPlan(mode) {
  if (!state.pendingReview) return;
  const extracted = state.pendingReview.plan;
  const current = getActivePlan();

  if (mode === 'replace') {
    current.title = extracted.title || current.title;
    if (extracted.advertisedDeadline) current.advertisedDeadline = extracted.advertisedDeadline;
    current.bufferDays = extracted.bufferDays;
    current.businessDaysOnly = extracted.businessDaysOnly;
    current.tasks = extracted.tasks.map((t) => ({ ...t, dependsOn: [...t.dependsOn] }));
    delete current.templateId;
    showToast(`Applied ${extracted.tasks.length} extracted requirements`);
  } else {
    // Merge with fresh IDs to avoid collisions
    const remap = new Map();
    const cloned = extracted.tasks.map((t) => {
      const newId = generateId('step');
      remap.set(t.id, newId);
      return { ...t, id: newId };
    });
    cloned.forEach((t) => {
      t.dependsOn = (t.dependsOn || []).map((oldId) => remap.get(oldId)).filter(Boolean);
      current.tasks.push(t);
    });
    if (extracted.advertisedDeadline && !current.advertisedDeadline) {
      current.advertisedDeadline = extracted.advertisedDeadline;
    }
    delete current.templateId;
    showToast(`Appended ${cloned.length} extracted requirements`);
  }

  closeReviewModal();
  persistPlans();
  renderAll();
}

/* ---------- AI Settings Modal ---------- */

let draftAIConfig = null;

function openAIModal() {
  draftAIConfig = structuredClone(state.aiConfig);
  syncAIModalFields();
  els.aiModalBackdrop.hidden = false;
  refreshBrowserAICapabilities();
}

function closeAIModal() {
  els.aiModalBackdrop.hidden = true;
  draftAIConfig = null;
}

function syncAIModalFields() {
  const active = draftAIConfig.activeProvider;
  els.providerTabs.forEach((tab) => {
    const isAct = tab.dataset.provider === active;
    tab.classList.toggle('is-active', isAct);
    tab.setAttribute('aria-selected', String(isAct));
  });
  els.providerPanes.forEach((pane) => {
    pane.hidden = pane.dataset.pane !== active;
  });

  els.chkAutoFallback.checked = Boolean(draftAIConfig.autoFallback);

  // Browser AI
  els.selectBrowserAIMode.value = draftAIConfig.browserAI.mode;
  els.selectWebLLMModel.value = draftAIConfig.browserAI.webllmModel;
  els.webllmModelWrap.hidden = draftAIConfig.browserAI.mode !== 'webllm';

  // Ollama / local server
  els.selectLocalServerType.value = draftAIConfig.ollama.serverType;
  els.inputLocalBaseUrl.value = draftAIConfig.ollama.baseUrl;
  els.inputLocalModel.value = draftAIConfig.ollama.model;
  els.inputLocalKey.value = draftAIConfig.ollama.apiKey;

  // Cloud API
  els.selectCloudVendor.value = draftAIConfig.cloud.vendor;
  els.inputCloudModel.value = draftAIConfig.cloud.model;
  els.inputCloudEndpoint.value = draftAIConfig.cloud.baseUrl;
  els.inputCloudKey.value = draftAIConfig.cloud.apiKey;
  els.cloudEndpointWrap.hidden =
    draftAIConfig.cloud.vendor !== 'custom' && draftAIConfig.cloud.vendor !== 'openrouter';

  els.activeProviderSummary.textContent = `Active: ${describeActiveProvider(draftAIConfig)}`;
}

async function refreshBrowserAICapabilities() {
  els.capPromptAPI.textContent = 'Checking…';
  els.capWebGPU.textContent = 'Checking…';
  const caps = await detectBrowserAICapabilities();

  els.capPromptAPI.textContent = caps.promptAPI;
  els.capPromptAPI.className = `status-chip ${
    caps.promptAPI === 'available' || caps.promptAPI === 'readily'
      ? 'is-ok'
      : caps.promptAPI === 'downloadable' || caps.promptAPI === 'after-download'
        ? 'is-warn'
        : 'is-bad'
  }`;

  els.capWebGPU.textContent = caps.webGPU ? 'Supported' : 'Not available';
  els.capWebGPU.className = `status-chip ${caps.webGPU ? 'is-ok' : 'is-bad'}`;
  els.browserAIHelp.textContent = caps.promptAPIDetail;
}

async function handleDetectOllama() {
  draftAIConfig.ollama.serverType = els.selectLocalServerType.value;
  draftAIConfig.ollama.baseUrl = els.inputLocalBaseUrl.value.trim();
  draftAIConfig.ollama.apiKey = els.inputLocalKey.value.trim();

  els.ollamaFeedback.hidden = false;
  els.ollamaFeedback.className = 'inline-feedback';
  els.ollamaFeedback.textContent = `Checking ${draftAIConfig.ollama.baseUrl}…`;

  try {
    const models = await detectLocalModels(draftAIConfig.ollama);
    if (models.length === 0) {
      els.ollamaFeedback.className = 'inline-feedback';
      els.ollamaFeedback.textContent =
        'Connected, but no models found. Pull one with e.g. `ollama pull llama3.2`.';
      return;
    }
    els.localModelDatalist.innerHTML = models
      .map((m) => `<option value="${escapeHTML(m)}"></option>`)
      .join('');
    if (!models.includes(els.inputLocalModel.value)) {
      els.inputLocalModel.value = models[0];
      draftAIConfig.ollama.model = models[0];
    }
    els.ollamaFeedback.className = 'inline-feedback is-ok';
    els.ollamaFeedback.textContent = `Detected ${models.length} model${models.length === 1 ? '' : 's'}: ${models.slice(0, 6).join(', ')}`;
  } catch (err) {
    els.ollamaFeedback.className = 'inline-feedback is-err';
    els.ollamaFeedback.textContent = `Could not reach server (${err?.message || err}). Ensure Ollama is running with OLLAMA_ORIGINS=*.`;
  }
}

/* ---------- Events ---------- */

function bindEvents() {
  // Case switcher & CRUD
  els.caseSelector.addEventListener('change', () => {
    state.activePlanId = els.caseSelector.value;
    persistPlans();
    renderAll();
  });

  els.btnNewCase.addEventListener('click', () => {
    const newPlan = {
      id: generateId('plan'),
      title: 'New Deadline',
      advertisedDeadline: state.referenceToday,
      bufferDays: 3,
      businessDaysOnly: false,
      tasks: [
        {
          id: generateId('step'),
          title: 'Request supporting document',
          category: 'document',
          durationDays: 5,
          dependsOn: [],
          confirmed: false,
        },
        {
          id: generateId('step'),
          title: 'Submit final application',
          category: 'submission',
          durationDays: 1,
          dependsOn: [],
          confirmed: true,
        },
      ],
    };
    newPlan.tasks[1].dependsOn = [newPlan.tasks[0].id];
    state.plans.unshift(newPlan);
    state.activePlanId = newPlan.id;
    persistPlans();
    renderAll();
    els.titleInput.focus();
    els.titleInput.select();
  });

  els.btnDeleteCase.addEventListener('click', () => {
    if (state.plans.length <= 1) {
      showToast('Keep at least one deadline in your workspace.');
      return;
    }
    state.plans = state.plans.filter((p) => p.id !== state.activePlanId);
    state.activePlanId = state.plans[0].id;
    persistPlans();
    renderAll();
    showToast('Deleted deadline');
  });

  // Header controls
  els.titleInput.addEventListener('input', () => {
    const plan = getActivePlan();
    plan.title = els.titleInput.value;
    renderCaseSelector();
    scheduleSave();
  });

  els.advertisedDateInput.addEventListener('change', () => {
    const plan = getActivePlan();
    plan.advertisedDeadline = els.advertisedDateInput.value;
    scheduleSave();
    renderAll();
  });

  els.bufferDaysInput.addEventListener('input', () => {
    const plan = getActivePlan();
    plan.bufferDays = Math.max(0, Math.min(60, Math.round(Number(els.bufferDaysInput.value) || 0)));
    scheduleSave();
    renderAll();
  });

  els.businessDaysInput.addEventListener('change', () => {
    const plan = getActivePlan();
    plan.businessDaysOnly = els.businessDaysInput.checked;
    scheduleSave();
    renderAll();
  });

  els.referenceTodayInput.addEventListener('change', () => {
    state.referenceToday = els.referenceTodayInput.value || todayISO();
    renderAll();
  });

  // Intake actions
  els.btnLoadSample.addEventListener('click', () => {
    els.intakeTextarea.value = SAMPLE_ANNOUNCEMENT;
    setIntakeStatus('Sample scholarship announcement loaded. Click “Analyze & Extract”.', '');
  });

  els.intakeFileInput.addEventListener('change', () => {
    const file = els.intakeFileInput.files?.[0];
    if (file) handleFileSelection(file);
    els.intakeFileInput.value = '';
  });

  els.btnClearFile.addEventListener('click', () => {
    state.attachedFile = null;
    els.attachedFilePill.hidden = true;
    els.attachedFileName.textContent = '';
    setIntakeStatus('', '');
  });

  // Drag & drop
  ['dragenter', 'dragover'].forEach((evt) => {
    els.intakeDropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      els.intakeDropzone.classList.add('is-dragover');
    });
  });
  ['dragleave', 'drop'].forEach((evt) => {
    els.intakeDropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      els.intakeDropzone.classList.remove('is-dragover');
    });
  });
  els.intakeDropzone.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) handleFileSelection(file);
  });

  els.btnExtract.addEventListener('click', runExtraction);

  // Tasks toolbar
  els.btnAddTask.addEventListener('click', () => {
    const plan = getActivePlan();
    plan.tasks.push({
      id: generateId('step'),
      title: 'New requirement step',
      category: 'document',
      durationDays: 3,
      dependsOn: [],
      confirmed: false,
    });
    delete plan.templateId;
    scheduleSave();
    renderAll();
  });

  els.btnConfirmAll.addEventListener('click', () => {
    const plan = getActivePlan();
    plan.tasks.forEach((t) => (t.confirmed = true));
    scheduleSave();
    renderAll();
    showToast('All processing-time estimates confirmed');
  });

  // Export menu
  els.btnExportMenu.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = els.exportMenu.hidden;
    els.exportMenu.hidden = !isHidden;
    els.btnExportMenu.setAttribute('aria-expanded', String(isHidden));
  });
  document.addEventListener('click', () => {
    els.exportMenu.hidden = true;
    els.btnExportMenu.setAttribute('aria-expanded', 'false');
  });

  els.btnExportICS.addEventListener('click', () => {
    const plan = getActivePlan();
    const schedule = computeSchedule(plan, state.referenceToday);
    if (!schedule.valid) return;
    const ics = generateICS(plan, schedule);
    const slug = (plan.title || 'realdeadline').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    triggerDownload(`${slug}.ics`, ics, 'text/calendar;charset=utf-8');
    showToast('Downloaded .ics calendar file');
  });

  els.btnExportJSON.addEventListener('click', () => {
    const data = JSON.stringify({ version: 1, plans: state.plans }, null, 2);
    triggerDownload('realdeadline-backup.json', data, 'application/json');
    showToast('Exported JSON backup');
  });

  els.inputImportJSON.addEventListener('change', async () => {
    const file = els.inputImportJSON.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const incoming = Array.isArray(parsed.plans) ? parsed.plans : Array.isArray(parsed) ? parsed : [];
      if (incoming.length === 0) throw new Error('No deadlines found in file.');
      state.plans = [...incoming, ...state.plans];
      state.activePlanId = incoming[0].id || state.plans[0].id;
      persistPlans();
      renderAll();
      showToast(`Imported ${incoming.length} deadline(s)`);
    } catch (err) {
      showToast(`Import failed: ${err?.message || err}`);
    }
    els.inputImportJSON.value = '';
  });

  // AI settings modal
  els.btnOpenAISettings.addEventListener('click', openAIModal);
  els.btnFooterAI.addEventListener('click', openAIModal);
  els.btnCloseAIModal.addEventListener('click', closeAIModal);
  els.btnCancelAIModal.addEventListener('click', closeAIModal);
  els.aiModalBackdrop.addEventListener('click', (e) => {
    if (e.target === els.aiModalBackdrop) closeAIModal();
  });

  els.providerTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      draftAIConfig.activeProvider = tab.dataset.provider;
      syncAIModalFields();
      if (tab.dataset.provider === 'browser-ai') refreshBrowserAICapabilities();
    });
  });

  els.chkAutoFallback.addEventListener('change', () => {
    draftAIConfig.autoFallback = els.chkAutoFallback.checked;
  });

  els.selectBrowserAIMode.addEventListener('change', () => {
    draftAIConfig.browserAI.mode = els.selectBrowserAIMode.value;
    syncAIModalFields();
  });
  els.selectWebLLMModel.addEventListener('change', () => {
    draftAIConfig.browserAI.webllmModel = els.selectWebLLMModel.value;
    syncAIModalFields();
  });
  els.btnCheckBrowserAI.addEventListener('click', refreshBrowserAICapabilities);
  els.btnTestBrowserAI.addEventListener('click', async () => {
    const caps = await detectBrowserAICapabilities();
    if (draftAIConfig.browserAI.mode === 'prompt-api') {
      showToast(`Prompt API status: ${caps.promptAPI}`);
    } else {
      showToast(caps.webGPU ? 'WebGPU ready for WebLLM' : 'WebGPU not supported here');
    }
  });

  els.selectLocalServerType.addEventListener('change', () => {
    draftAIConfig.ollama.serverType = els.selectLocalServerType.value;
    if (draftAIConfig.ollama.serverType === 'ollama' && els.inputLocalBaseUrl.value.includes('1234')) {
      els.inputLocalBaseUrl.value = 'http://localhost:11434';
    } else if (draftAIConfig.ollama.serverType === 'openai-compatible' && els.inputLocalBaseUrl.value.includes('11434')) {
      els.inputLocalBaseUrl.value = 'http://localhost:1234/v1';
    }
    draftAIConfig.ollama.baseUrl = els.inputLocalBaseUrl.value.trim();
    syncAIModalFields();
  });
  els.inputLocalBaseUrl.addEventListener('input', () => {
    draftAIConfig.ollama.baseUrl = els.inputLocalBaseUrl.value.trim();
  });
  els.inputLocalModel.addEventListener('input', () => {
    draftAIConfig.ollama.model = els.inputLocalModel.value.trim();
    els.activeProviderSummary.textContent = `Active: ${describeActiveProvider(draftAIConfig)}`;
  });
  els.inputLocalKey.addEventListener('input', () => {
    draftAIConfig.ollama.apiKey = els.inputLocalKey.value.trim();
  });
  els.btnDetectOllama.addEventListener('click', handleDetectOllama);

  els.selectCloudVendor.addEventListener('change', () => {
    const vendor = els.selectCloudVendor.value;
    draftAIConfig.cloud.vendor = vendor;
    const def = CLOUD_VENDOR_DEFAULTS[vendor];
    if (def) {
      draftAIConfig.cloud.model = def.model;
      draftAIConfig.cloud.baseUrl = def.baseUrl;
    }
    syncAIModalFields();
  });
  els.inputCloudModel.addEventListener('input', () => {
    draftAIConfig.cloud.model = els.inputCloudModel.value.trim();
    els.activeProviderSummary.textContent = `Active: ${describeActiveProvider(draftAIConfig)}`;
  });
  els.inputCloudEndpoint.addEventListener('input', () => {
    draftAIConfig.cloud.baseUrl = els.inputCloudEndpoint.value.trim();
  });
  els.inputCloudKey.addEventListener('input', () => {
    draftAIConfig.cloud.apiKey = els.inputCloudKey.value.trim();
  });

  els.btnSaveAISettings.addEventListener('click', () => {
    state.aiConfig = structuredClone(draftAIConfig);
    persistAIConfig();
    renderAIStatusPill();
    closeAIModal();
    showToast(`Extraction engine set to ${describeActiveProvider(state.aiConfig)}`);
  });

  // Review modal
  els.btnCloseReviewModal.addEventListener('click', closeReviewModal);
  els.btnReviewCancel.addEventListener('click', closeReviewModal);
  els.btnReviewMerge.addEventListener('click', () => applyReviewedPlan('merge'));
  els.btnReviewReplace.addEventListener('click', () => applyReviewedPlan('replace'));
  els.reviewModalBackdrop.addEventListener('click', (e) => {
    if (e.target === els.reviewModalBackdrop) closeReviewModal();
  });

  // Online/offline badge
  const updateOnline = () => {
    els.offlineBadge.textContent = navigator.onLine ? 'Ready offline' : 'Offline mode';
  };
  window.addEventListener('online', updateOnline);
  window.addEventListener('offline', updateOnline);
  updateOnline();

  // Escape key closes modals
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!els.reviewModalBackdrop.hidden) closeReviewModal();
      else if (!els.aiModalBackdrop.hidden) closeAIModal();
    }
  });
}

function registerSW() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Ignore SW errors in restricted environments
      });
    });
  }
}

function cacheElements() {
  els.caseSelector = $('case-selector');
  els.btnNewCase = $('btn-new-case');
  els.btnDeleteCase = $('btn-delete-case');
  els.saveIndicator = $('save-indicator');
  els.btnOpenAISettings = $('btn-open-ai-settings');
  els.aiStatusDot = $('ai-status-dot');
  els.aiStatusLabel = $('ai-status-label');
  els.btnExportMenu = $('btn-export-menu');
  els.exportMenu = $('export-menu');
  els.btnExportICS = $('btn-export-ics');
  els.btnExportJSON = $('btn-export-json');
  els.inputImportJSON = $('input-import-json');

  els.titleInput = $('deadline-title-input');
  els.advertisedDateInput = $('input-advertised-date');
  els.bufferDaysInput = $('input-buffer-days');
  els.businessDaysInput = $('input-business-days');
  els.referenceTodayInput = $('input-reference-today');

  els.templateChips = $('template-chips');
  els.intakeDropzone = $('intake-dropzone');
  els.intakeTextarea = $('intake-textarea');
  els.intakeFileInput = $('intake-file-input');
  els.attachedFilePill = $('attached-file-pill');
  els.attachedFileName = $('attached-file-name');
  els.btnClearFile = $('btn-clear-file');
  els.btnLoadSample = $('btn-load-sample');
  els.btnExtract = $('btn-extract');
  els.btnExtractLabel = $('btn-extract-label');
  els.intakeStatus = $('intake-status');

  els.taskCountBadge = $('task-count-badge');
  els.btnConfirmAll = $('btn-confirm-all');
  els.btnAddTask = $('btn-add-task');
  els.taskList = $('task-list');
  els.tasksEmpty = $('tasks-empty');

  els.verdictStartDate = $('verdict-start-date');
  els.verdictRemainingBadge = $('verdict-remaining-badge');
  els.verdictExplainer = $('verdict-explainer');
  els.summaryTableBody = $('summary-table-body');
  els.timelineSpanLabel = $('timeline-span-label');
  els.timelineContainer = $('timeline-container');
  els.scheduleAlerts = $('schedule-alerts');
  els.criticalPathChain = $('critical-path-chain');
  els.offlineBadge = $('offline-badge');
  els.btnFooterAI = $('btn-footer-ai');

  // AI modal
  els.aiModalBackdrop = $('ai-modal-backdrop');
  els.btnCloseAIModal = $('btn-close-ai-modal');
  els.btnCancelAIModal = $('btn-cancel-ai-modal');
  els.btnSaveAISettings = $('btn-save-ai-settings');
  els.providerTabs = Array.from(document.querySelectorAll('.provider-tab'));
  els.providerPanes = Array.from(document.querySelectorAll('.provider-pane'));
  els.chkAutoFallback = $('chk-auto-fallback');
  els.selectBrowserAIMode = $('select-browser-ai-mode');
  els.webllmModelWrap = $('browser-ai-webllm-model-wrap');
  els.selectWebLLMModel = $('select-webllm-model');
  els.capPromptAPI = $('cap-prompt-api');
  els.capWebGPU = $('cap-webgpu');
  els.browserAIHelp = $('browser-ai-help');
  els.btnCheckBrowserAI = $('btn-check-browser-ai');
  els.btnTestBrowserAI = $('btn-test-browser-ai');
  els.selectLocalServerType = $('select-local-server-type');
  els.inputLocalBaseUrl = $('input-local-base-url');
  els.inputLocalModel = $('input-local-model');
  els.localModelDatalist = $('local-model-datalist');
  els.inputLocalKey = $('input-local-key');
  els.btnDetectOllama = $('btn-detect-ollama');
  els.ollamaFeedback = $('ollama-feedback');
  els.selectCloudVendor = $('select-cloud-vendor');
  els.inputCloudModel = $('input-cloud-model');
  els.cloudEndpointWrap = $('cloud-endpoint-wrap');
  els.inputCloudEndpoint = $('input-cloud-endpoint');
  els.inputCloudKey = $('input-cloud-key');
  els.activeProviderSummary = $('active-provider-summary');

  // Review modal
  els.reviewModalBackdrop = $('review-modal-backdrop');
  els.btnCloseReviewModal = $('btn-close-review-modal');
  els.btnReviewCancel = $('btn-review-cancel');
  els.btnReviewMerge = $('btn-review-merge');
  els.btnReviewReplace = $('btn-review-replace');
  els.reviewModalBody = $('review-modal-body');
  els.reviewProviderBadge = $('review-provider-badge');

  els.toastRegion = $('toast-region');
}

function init() {
  cacheElements();
  loadPersistedState();
  bindEvents();
  renderAll();
  registerSW();
}

init();
