let jobs = [];
let scheduledJobs = [];
let applications = [];
let profilesList = [];
let applicantName = 'Applicant';
let currentTab = 'dashboard';
let sendMode = 'now'; // 'now' or 'schedule'
let currentJobId = null;
let activeDialogId = null;
let dialogReturnFocus = null;

const $ = id => document.getElementById(id);
const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function activateDialog(id, focusSelector = 'button, input, select, textarea') {
  const dialog = $(id);
  if (!dialog) return;
  dialogReturnFocus = document.activeElement;
  activeDialogId = id;
  dialog.setAttribute('aria-hidden', 'false');
  dialog.classList.remove('hidden');
  requestAnimationFrame(() => dialog.querySelector(focusSelector)?.focus());
}

function deactivateDialog(id) {
  const dialog = $(id);
  if (!dialog) return;
  dialog.setAttribute('aria-hidden', 'true');
  dialog.classList.add('hidden');
  if (activeDialogId === id) {
    activeDialogId = null;
    const returnFocus = dialogReturnFocus;
    dialogReturnFocus = null;
    if (returnFocus?.isConnected) returnFocus.focus();
  }
}

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (activeDialogId) {
      event.preventDefault();
      if (activeDialogId === 'confirmModal') $('confirmCancelBtn')?.click();
      else if (activeDialogId === 'editModal') closeEditModal();
      else closeModal();
      return;
    }
    closeSidebar();
  }
  if (event.key === 'Tab' && activeDialogId) {
    const dialog = $(activeDialogId)?.querySelector('[role="dialog"], [role="alertdialog"]');
    const controls = [...(dialog?.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])') || [])].filter(el => el.offsetParent !== null);
    if (!controls.length) return;
    if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1).focus(); }
    else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0].focus(); }
  }
});

// ========================================================
// TOAST NOTIFICATION SYSTEM
// ========================================================
function showToast(message, type = 'info', duration = 3500) {
  const container = $('toastContainer');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast-card toast-${type}`;

  const iconMap = {
    success: '✅',
    error: '❌',
    warning: '⚠️',
    info: 'ℹ️'
  };

  toast.innerHTML = `
    <span class="toast-icon">${iconMap[type] || 'ℹ️'}</span>
    <div class="toast-body">${escapeHtml(message)}</div>
    <button type="button" class="toast-close-btn" aria-label="Close">✕</button>
  `;

  toast.querySelector('.toast-close-btn').addEventListener('click', () => {
    dismissToast(toast);
  });

  container.appendChild(toast);

  const timer = setTimeout(() => {
    dismissToast(toast);
  }, duration);

  function dismissToast(el) {
    clearTimeout(timer);
    el.classList.add('toast-hiding');
    setTimeout(() => el.remove(), 250);
  }
}

// ========================================================
// CONFIRMATION DIALOG (Async Promise)
// ========================================================
function showConfirmDialog({
  title = 'Confirm Action',
  message = 'Are you sure you want to proceed?',
  detail = '',
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  isDanger = true
}) {
  return new Promise(resolve => {
    const modal = $('confirmModal');
    $('confirmTitle').textContent = title;
    $('confirmMessage').textContent = message;

    const detailEl = $('confirmDetail');
    if (detail) {
      detailEl.textContent = detail;
      detailEl.classList.remove('hidden');
    } else {
      detailEl.classList.add('hidden');
    }

    const okBtn = $('confirmOkBtn');
    okBtn.textContent = confirmText;
    okBtn.className = isDanger ? 'btn-danger' : 'btn-primary';

    const cancelBtn = $('confirmCancelBtn');
    cancelBtn.textContent = cancelText;

    activateDialog('confirmModal', '#confirmCancelBtn');

    function cleanup(result) {
      deactivateDialog('confirmModal');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      resolve(result);
    }

    function onOk() { cleanup(true); }
    function onCancel() { cleanup(false); }

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
  });
}

// API Client
async function api(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  const r = await fetch(url, { ...options, headers });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

// IST display helper (browser-side: Asia/Kolkata)
function toISTDisplay(isoString) {
  if (!isoString) return '';
  return new Date(isoString).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true
  });
}

// Mobile Sidebar Controls
function toggleSidebar() {
  const open = !$('appSidebar')?.classList.contains('open');
  $('appSidebar')?.classList.toggle('open', open);
  $('sidebarOverlay')?.classList.toggle('active', open);
  $('sidebarToggleBtn')?.setAttribute('aria-expanded', String(open));
  $('sidebarToggleBtn')?.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
  $('sidebarCloseBtn')?.setAttribute('aria-expanded', String(open));
  if (open) $('sidebarCloseBtn')?.focus();
}

function closeSidebar() {
  $('appSidebar')?.classList.remove('open');
  $('sidebarOverlay')?.classList.remove('active');
  $('sidebarToggleBtn')?.setAttribute('aria-expanded', 'false');
  $('sidebarToggleBtn')?.setAttribute('aria-label', 'Open navigation');
  $('sidebarCloseBtn')?.setAttribute('aria-expanded', 'false');
}

$('sidebarToggleBtn')?.addEventListener('click', toggleSidebar);
$('sidebarCloseBtn')?.addEventListener('click', closeSidebar);
$('sidebarOverlay')?.addEventListener('click', closeSidebar);

// Navigation & Tab Switching
const tabTitles = {
  dashboard: 'Dashboard',
  feed: 'Job Pipeline & Feed',
  pipeline: 'Job Pipeline',
  scheduled: 'Scheduled Queue',
  applications: 'Sent Applications History',
  settings: 'Settings & CV Profiles'
};

window.switchTab = tabId => {
  currentTab = tabId;
  document.querySelectorAll('.nav-tab[data-tab]').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tabId);
    if (b.dataset.tab === tabId) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  document.querySelectorAll('.tab-view').forEach(v => {
    v.classList.toggle('active', v.id === `view-${tabId}`);
  });

  if ($('currentViewTitle')) {
    $('currentViewTitle').textContent = tabTitles[tabId] || 'Dashboard';
  }

  closeSidebar();
  if (window.matchMedia('(max-width: 1024px)').matches && document.activeElement?.closest('#appSidebar')) $('mainContent')?.focus();

  if (tabId === 'feed') renderJobFeed();
  if (tabId === 'pipeline') renderPipeline();
  if (tabId === 'scheduled') renderScheduledQueue();
  if (tabId === 'applications') renderApplicationsTable();
};

window.openDiscover = () => {
  switchTab('dashboard');
  $('jobText')?.focus();
};
window.openProfiles = () => {
  switchTab('settings');
  $('profilesListContainer')?.scrollIntoView({ block: 'start' });
};

document.querySelectorAll('.nav-tab[data-tab]').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

let refreshSequence = 0;
let lastHealth = null;
const resourceState = {};

function sectionError(id, message) {
  const target = $(id);
  if (!target) return;
  target.replaceChildren();
  const text = document.createElement('p');
  text.textContent = message;
  const retry = document.createElement('button');
  retry.className = 'btn-secondary';
  retry.textContent = 'Retry';
  retry.addEventListener('click', refresh);
  target.append(text, retry);
}

// Each section can finish independently. A slow request cannot hold the others open.
async function refresh() {
  const sequence = ++refreshSequence;
  const resources = {
    health: ['/api/health', []], profiles: ['/api/profiles', ['profilesListContainer']],
    jobs: ['/api/jobs', ['recentJobs', 'jobsFeedContainer', 'pipelineList', 'upcomingFollowups']],
    scheduled: ['/api/scheduled', ['scheduledList']],
    applications: ['/api/applications', ['applicationsTableContainer']]
  };
  const load = async (name, [url, sections]) => {
    resourceState[name] = 'loading';
    sections.forEach(id => { const el = $(id); if (el) { el.setAttribute('aria-busy', 'true'); el.classList.add('is-loading'); } });
    try {
      const data = await api(url, { signal: AbortSignal.timeout(15000) });
      if (sequence !== refreshSequence) return;
      resourceState[name] = 'ready';
      if (name === 'health') {
        lastHealth = data;
        applicantName = data.applicantName || 'Applicant';
        $('applicantDisplay').textContent = `${applicantName} · Assistant`;
        $('sidebarUserName').textContent = applicantName;
        $('userAvatar').textContent = applicantName.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase();
        updateStatusPills(data);
      } else if (name === 'profiles') { profilesList = data || []; renderProfiles(); }
      else if (name === 'jobs') {
        jobs = data || [];
        $('badge-jobs').textContent = jobs.length;
        renderDashboardStats(); renderJobFeed(); renderPipeline();
      } else if (name === 'scheduled') {
        scheduledJobs = data || [];
        $('badge-scheduled').textContent = scheduledJobs.length;
        renderScheduledQueue();
        if (resourceState.jobs === 'ready') renderDashboardStats();
      } else {
        applications = data || [];
        $('badge-apps').textContent = applications.length;
        renderApplicationsTable();
        if (resourceState.jobs === 'ready') renderDashboardStats();
      }
      if (lastHealth && resourceState.profiles === 'ready') renderSettingsView(lastHealth);
    } catch (err) {
      if (sequence !== refreshSequence) return;
      resourceState[name] = 'error';
      sections.forEach(id => sectionError(id, `Could not load ${name}. ${err.message}`));
      if (name === 'jobs') {
        ['stat-total-jobs', 'stat-sent-apps', 'stat-suitable', 'stat-shortlisted', 'stat-interviews', 'stat-offers', 'stat-top-match'].forEach(id => { $(id).textContent = '—'; });
        $('dailySummary').textContent = 'Job summary unavailable.';
        $('dashboardFunnel').textContent = 'Funnel unavailable.';
      }
      if (name === 'scheduled') $('stat-scheduled-apps').textContent = '—';
      if (['scheduled', 'applications'].includes(name) && resourceState.jobs === 'ready') renderDashboardStats();
      if (name === 'health') {
        ['setting-db-info', 'setting-gmail-info', 'setting-telegram-info'].forEach(id => { if ($(id)) $(id).textContent = 'Status unavailable. Use Refresh to retry.'; });
      }
    } finally {
      if (sequence === refreshSequence) sections.forEach(id => { const el = $(id); if (el) { el.setAttribute('aria-busy', 'false'); el.classList.remove('is-loading'); } });
    }
  };
  await Promise.allSettled(Object.entries(resources).map(([name, spec]) => load(name, spec)));
}

function updateStatusPills(health) {
  const gmailPill = $('gmailStatus');
  if (health.gmailConfigured) {
    gmailPill.className = 'status-pill online';
    gmailPill.innerHTML = '<span class="dot"></span> Gmail Online';
  } else {
    gmailPill.className = 'status-pill offline';
    gmailPill.innerHTML = '<span class="dot"></span> Gmail Not Configured';
  }

  const dbPill = $('dbStatus');
  if (health.mongoConnected) {
    dbPill.className = 'status-pill online';
    dbPill.innerHTML = '<span class="dot"></span> MongoDB Atlas';
  } else {
    dbPill.className = 'status-pill';
    dbPill.innerHTML = '<span class="dot"></span> Local Storage';
  }
}

// 1. DASHBOARD TAB
function indiaDate(value = new Date()) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const part = type => parts.find(p => p.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function reachedStage(job, stage) {
  const p = job.pipeline || {};
  const stages = [p.stage, ...(p.timeline || []).flatMap(e => [e.from, e.to])];
  if (stage === 'Applied') return stages.some(s => ['Applied', 'Follow-up Due', 'Interview', 'Offer'].includes(s));
  return stages.includes(stage);
}

function suitableJob(job) {
  return (job.ranking || []).some(r => r.isEligible === true && r.recommendation === 'Apply');
}

function renderDashboardStats() {
  $('stat-total-jobs').textContent = jobs.length;
  const suitable = jobs.filter(suitableJob);
  const applied = jobs.filter(j => reachedStage(j, 'Applied'));
  const interviews = jobs.filter(j => reachedStage(j, 'Interview'));
  const offers = jobs.filter(j => reachedStage(j, 'Offer'));
  $('stat-sent-apps').textContent = applied.length;
  $('stat-scheduled-apps').textContent = resourceState.scheduled === 'ready' ? scheduledJobs.length : '—';
  $('stat-suitable').textContent = suitable.length;
  $('stat-shortlisted').textContent = jobs.filter(j => j.pipeline?.stage === 'Shortlisted').length;
  $('stat-interviews').textContent = interviews.length;
  $('stat-offers').textContent = offers.length;
  const today = indiaDate();
  const newToday = jobs.filter(j => indiaDate(j.createdAt) === today).length;
  const updatesToday = jobs.reduce((n, j) => n + (j.pipeline?.timeline || []).filter(e => indiaDate(e.at) === today).length, 0);
  $('dailySummary').textContent = `${newToday} jobs discovered today · ${updatesToday} pipeline updates`;
  const suitableIds = new Set(suitable.map(j => j.id));
  const suitableApplied = applied.filter(j => suitableIds.has(j.id));
  const funnel = [['Discovered', jobs.length], ['Suitable', suitable.length], ['Applied', suitableApplied.length], ['Interview', interviews.filter(j => suitableIds.has(j.id)).length], ['Offer', offers.filter(j => suitableIds.has(j.id)).length]];
  $('dashboardFunnel').innerHTML = funnel.map(([label, count]) => `<div class="funnel-step"><span>${label}</span><strong>${count}</strong></div>`).join('');
  const followups = jobs.filter(j => j.pipeline?.followUpAt && ['Applied', 'Follow-up Due', 'Interview'].includes(j.pipeline.stage))
    .sort((a, b) => a.pipeline.followUpAt.localeCompare(b.pipeline.followUpAt)).slice(0, 6);
  $('upcomingFollowups').innerHTML = followups.length ? followups.map(j => `
    <div class="pipeline-item"><div class="pipeline-info"><strong>${escapeHtml(j.parsed?.title || 'Untitled job')}</strong>
    <span>${escapeHtml(j.parsed?.company || 'Company not specified')} · ${escapeHtml(j.pipeline.followUpAt)}${j.pipeline.followUpAt <= today ? ' · Due' : ''}</span></div>
    <button class="btn-secondary" data-open-pipeline="${escapeHtml(j.id)}">Review</button></div>`).join('') : '<div class="empty-state">No follow-ups scheduled. Add one in the pipeline after recording an application.</div>';

  const topMatch = jobs.length
    ? Math.max(...jobs.map(j => j.ranking?.[0]?.score || 0))
    : 0;
  $('stat-top-match').textContent = `${topMatch}%`;

  // Recent Pipeline (up to 4)
  const recentJobsContainer = $('recentJobs');
  if (!jobs.length) {
    recentJobsContainer.innerHTML = '<div class="empty-state">No jobs added yet. Paste a job post above!</div>';
  } else {
    recentJobsContainer.innerHTML = jobs.slice(0, 4).map(j => {
      const p = j.parsed || {};
      const score = j.ranking?.[0]?.score || 0;
      return `
        <div class="pipeline-item">
          <div class="pipeline-info">
            <strong>${escapeHtml(p.title || 'Untitled Job')}</strong>
            <span>${escapeHtml(p.company || 'Unknown Company')} · ${escapeHtml(p.location || 'Location Not Specified')}</span>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="score-badge ${score >= 70 ? 'score-high' : score >= 40 ? 'score-med' : 'score-low'}">${score}%</span>
            <button class="btn-secondary" style="padding: 6px 10px; font-size:12px;" onclick="openEmailModal('${j.id}')">Review</button>
          </div>
        </div>
      `;
    }).join('');
  }

  // Recent Activity (Scheduled & Sent)
  const activityContainer = $('recentActivity');
  if (resourceState.scheduled !== 'ready' || resourceState.applications !== 'ready') {
    if (resourceState.scheduled === 'error' || resourceState.applications === 'error') sectionError('recentActivity', 'Recent activity could not be loaded.');
    else activityContainer.textContent = 'Loading recent activity…';
    return;
  }
  const activityItems = [];

  scheduledJobs.forEach(s => {
    activityItems.push({
      type: 'scheduled',
      title: s.parsed?.title || 'Job Application',
      company: s.parsed?.company || 'Company',
      time: s.scheduledAt,
      id: s.id
    });
  });

  applications.slice(0, 3).forEach(a => {
    activityItems.push({
      type: 'sent',
      title: a.title,
      company: a.company,
      time: a.sentAt
    });
  });

  if (!activityItems.length) {
    activityContainer.innerHTML = '<div class="empty-state">No scheduled or sent applications yet.</div>';
  } else {
    activityContainer.innerHTML = activityItems.slice(0, 4).map(item => {
      if (item.type === 'scheduled') {
        const timeStr = new Date(item.time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        return `
          <div class="pipeline-item" style="border-left: 3px solid var(--brand-primary);">
            <div class="pipeline-info">
              <strong>⏰ Scheduled: ${escapeHtml(item.title)}</strong>
              <span>Target: ${escapeHtml(timeStr)} (${escapeHtml(item.company)})</span>
            </div>
            <button class="btn-danger" style="padding: 5px 8px; font-size:11px;" onclick="cancelSchedule('${item.id}')">Cancel</button>
          </div>
        `;
      } else {
        const timeStr = new Date(item.time).toLocaleDateString([], { month: 'short', day: 'numeric' });
        return `
          <div class="pipeline-item" style="border-left: 3px solid var(--color-emerald);">
            <div class="pipeline-info">
              <strong>🚀 Sent: ${escapeHtml(item.title)}</strong>
            <span>Accepted by provider for ${escapeHtml(item.company)} · ${escapeHtml(timeStr)}</span>
            </div>
            <span class="status-tag sent">Accepted</span>
          </div>
        `;
      }
    }).join('');
  }
}

function renderPipeline() {
  const container = $('pipelineList');
  if (!container || resourceState.jobs !== 'ready') return;
  const filter = $('pipelineFilter')?.value || 'all';
  const stages = ['Discovered', 'Shortlisted', 'Ready to Apply', 'Applied', 'Follow-up Due', 'Interview', 'Offer', 'Rejected', 'Withdrawn'];
  if ($('pipelineFilter') && $('pipelineFilter').options.length === 1) {
    stages.forEach(stage => $('pipelineFilter').add(new Option(stage, stage)));
  }
  const filtered = jobs.filter(j => (j.status !== 'Not relevant' || j.pipeline?.revision > 0) && (filter === 'all' || j.pipeline?.stage === filter));
  if (!filtered.length) { container.innerHTML = '<div class="empty-state">No applications in this view. Add a job or change the status filter.</div>'; return; }
  container.innerHTML = filtered.map(j => {
    const p = j.pipeline || {};
    const allowed = j.pipelineAllowedStages || [p.stage || 'Discovered'];
    const timeline = (p.timeline || []).slice().reverse().map(e => `<li>${escapeHtml(e.at ? new Date(e.at).toLocaleString() : 'Date unknown')} · ${escapeHtml(e.type === 'stage_changed' ? `${e.from} → ${e.to}` : 'Details updated')}</li>`).join('');
    return `<article class="pipeline-card" data-pipeline-card="${escapeHtml(j.id)}">
      <div class="section-head"><div><h3>${escapeHtml(j.parsed?.title || 'Untitled job')}</h3><p>${escapeHtml(j.parsed?.company || 'Company not specified')} · ${escapeHtml(p.stage || 'Discovered')}</p></div></div>
      <form class="pipeline-form" data-pipeline-id="${escapeHtml(j.id)}" data-revision="${p.revision || 0}">
        <label>Application status<select name="stage">${allowed.map(s => `<option value="${escapeHtml(s)}" ${s === p.stage ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}</select></label>
        <label>Applied date<input type="date" name="appliedAt" value="${escapeHtml(p.appliedAt)}"></label>
        <label>Follow-up date<input type="date" name="followUpAt" value="${escapeHtml(p.followUpAt)}"></label>
        <label>Default follow-up (business days)<input type="number" name="followUpBusinessDays" min="1" max="30" value="${p.followUpBusinessDays || 4}"></label>
        <label>Recruiter name<input name="recruiterName" value="${escapeHtml(p.recruiterName)}"></label>
        <label>Recruiter email<input type="email" name="recruiterEmail" value="${escapeHtml(p.recruiterEmail)}"></label>
        <label>Recruiter response<textarea name="recruiterResponse">${escapeHtml(p.recruiterResponse)}</textarea></label>
        <label>Notes<textarea name="notes">${escapeHtml(p.notes)}</textarea></label>
        <button class="btn-primary" type="submit">Save pipeline details</button>
      </form>
      <details><summary>Application timeline</summary>${timeline ? `<ol>${timeline}</ol>` : '<p>No changes recorded yet.</p>'}</details>
    </article>`;
  }).join('');
}

window.openPipeline = id => {
  if ($('pipelineFilter')) $('pipelineFilter').value = 'all';
  switchTab('pipeline');
  renderPipeline();
  [...document.querySelectorAll('[data-pipeline-card]')].find(el => el.dataset.pipelineCard === id)?.scrollIntoView({ block: 'start' });
};
document.addEventListener('click', event => {
  const button = event.target.closest('[data-open-pipeline]');
  if (button) openPipeline(button.dataset.openPipeline);
});
$('pipelineFilter')?.addEventListener('change', renderPipeline);
$('pipelineList')?.addEventListener('submit', async event => {
  const form = event.target.closest('.pipeline-form');
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  const values = Object.fromEntries(new FormData(form));
  values.revision = Number(form.dataset.revision);
  values.followUpBusinessDays = Number(values.followUpBusinessDays);
  const original = jobs.find(j => j.id === form.dataset.pipelineId)?.pipeline;
  if (!values.appliedAt && !original?.appliedAt) delete values.appliedAt;
  if (!values.followUpAt && !original?.followUpAt) delete values.followUpAt;
  button.disabled = true;
  try {
    await api(`/api/jobs/${encodeURIComponent(form.dataset.pipelineId)}/pipeline`, { method: 'PATCH', body: JSON.stringify(values) });
    await refresh();
    showToast('Pipeline details saved.', 'success');
  } catch (err) { showToast(err.message, 'error'); }
  finally { button.disabled = false; }
});

function formatScheduleToastDate(date) {
  const d = date.getDate();
  const m = date.toLocaleString('en-US', { month: 'short' });
  const t = date.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${d} ${m} at ${t}`;
}

// 2. JOB FEED TAB
function renderJobFeed() {
  const container = $('jobsFeedContainer');
  const query = ($('jobSearch')?.value || '').toLowerCase().trim();
  const statusFilter = $('statusFilter')?.value || 'all';
  const sortFilter = $('sortFilter')?.value || 'score';

  let filtered = [...jobs];

  if (query) {
    filtered = filtered.filter(j => {
      const p = j.parsed || {};
      const searchTarget = `${p.title} ${p.company} ${p.location} ${(p.skills || []).join(' ')} ${p.raw}`.toLowerCase();
      return searchTarget.includes(query);
    });
  }

  if (statusFilter !== 'all') {
    filtered = filtered.filter(j => j.status === statusFilter);
  }

  if (sortFilter === 'score') {
    filtered.sort((a, b) => (b.ranking?.[0]?.score || 0) - (a.ranking?.[0]?.score || 0));
  } else if (sortFilter === 'newest') {
    filtered.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  }

  if (!filtered.length) {
    container.innerHTML = '<div class="empty-state">No matching jobs found. Try adjusting your search query or filters.</div>';
    return;
  }

  container.innerHTML = filtered.map(j => {
    const p = j.parsed || {};
    const selected = (j.ranking || []).find(x => x.id === j.selectedProfileId) || j.ranking?.[0] || {};
    const score = selected.score || 0;
    const validationScore = j.jobValidationScore ?? j.qualityScore;
    const isSent = j.status === 'Email sent' || Boolean(j.sentAt);

    // Authoritative Recommendation ("Apply" vs "Do not apply") & Explanations
    const recommendation = selected.recommendation || (score >= 60 && selected.isEligible !== false ? 'Apply' : 'Do not apply');
    const why = selected.why || (recommendation === 'Apply' ? 'Strong skill alignment, suitable experience, and preferred location.' : 'Low skill alignment or role mismatch with available CV profiles.');
    const gaps = selected.gaps || '';

    // Required vs Preferred skills breakdown
    const reqMatched = (selected.breakdown?.requiredSkills?.matched || []).map(s => `<span class="skill-pill required-matched">✓ ${escapeHtml(s)}</span>`).join('');
    const reqMissing = (selected.breakdown?.requiredSkills?.missing || []).map(s => `<span class="skill-pill required-missing">✗ ${escapeHtml(s)}</span>`).join('');
    const prefMatched = (selected.breakdown?.preferredSkills?.matched || []).map(s => `<span class="skill-pill preferred-matched">★ ${escapeHtml(s)}</span>`).join('');
    const fallbackSkills = (p.skills || []).map(s => `<span class="skill-pill">${escapeHtml(s)}</span>`).join('');
    
    const skillsHtml = (reqMatched || reqMissing || prefMatched)
      ? `${reqMatched} ${reqMissing} ${prefMatched}`
      : fallbackSkills || '<span style="font-size:12px; color:var(--text-muted);">No specific tech tags detected</span>';

    const unmet = (selected.unmetRequirements || p.unmetRequirements || []);
    const unmetHtml = unmet.length ? `<div class="unmet-banner">⚠️ ${escapeHtml(unmet.join(' · '))}</div>` : '';
    const explanationHtml = selected.explanation ? `<div class="match-explanation">💡 <strong>Match breakdown:</strong> ${escapeHtml(selected.explanation)}</div>` : '';

    const rankingHtml = (j.ranking || []).map(r => `
      <div class="rank-item ${r.id === j.selectedProfileId ? 'selected' : ''}">
        <strong>${r.score}%</strong>
        <span>${escapeHtml(r.name)}${r.id === j.selectedProfileId ? ' ✓' : ''}</span>
      </div>
    `).join('');

    let statusClass = 'review';
    if (j.status === 'Scheduled') statusClass = 'scheduled';
    if (j.status === 'Email sent') statusClass = 'sent';
    if (j.status === 'Not relevant') statusClass = 'not-relevant';
    if (j.status === 'Schedule failed') statusClass = 'failed';
    if (j.status === 'Ambiguous') statusClass = 'ambiguous';
    if (j.status === 'Sending') statusClass = 'sending';

    // Scheduled time in IST
    const scheduledTimeIST = j.scheduledAt
      ? (j.scheduledAtIST || toISTDisplay(j.scheduledAt))
      : '';

    // Sent time in IST
    const sentTimeIST = j.sentAt
      ? (j.sentAtIST || toISTDisplay(j.sentAt))
      : '';

    // Schedule failed / Ambiguous banner with reason + action buttons
    const failureBannerHtml = j.status === 'Schedule failed' && j.failureReason
      ? `<div class="failure-banner">❌ <strong>Schedule failed:</strong> ${escapeHtml(j.failureReason)} <button class="btn-primary btn-sm" onclick="openEmailModal('${j.id}')">Retry</button></div>`
      : j.status === 'Ambiguous'
      ? `<div class="failure-banner" style="background:#fffbeb; border-color:#fde68a; color:#92400e;">
           <span>⚠️ <strong>Dispatch Ambiguous:</strong> Transmission interrupted or timed out. Check Gmail Sent folder.</span>
           <div style="display:inline-flex; gap:6px; margin-left:auto;">
             <button class="btn-primary btn-sm" style="background:#10b981; border-color:#059669;" onclick="reconcileJob('${j.id}', 'confirm_delivered')">✅ Confirm Delivered</button>
             <button class="btn-secondary btn-sm" onclick="reconcileJob('${j.id}', 'retry_schedule')">🔁 Reschedule</button>
             <button class="btn-muted btn-sm" onclick="reconcileJob('${j.id}', 'mark_cancelled')">Cancel</button>
           </div>
         </div>`
      : '';

    // LinkedIn / source link
    const jobLink = j.linkedinUrl || j.sourceUrl || (p.url && p.url.includes('linkedin') ? p.url : '') || j.sourceUrl;
    const isLinkedIn = jobLink && /linkedin\.com/i.test(jobLink);
    const jobLinkHtml = jobLink
      ? `<a href="${escapeHtml(jobLink)}" target="_blank" rel="noreferrer" class="btn-text linkedin-link">${isLinkedIn ? '🔗 View on LinkedIn' : '🌐 View Source'} ↗</a>`
      : '';

    // Copy/Share link button
    const copyLinkHtml = jobLink
      ? `<button class="btn-secondary btn-sm" onclick="copyJobLink('${escapeHtml(jobLink)}')" title="Copy job link">📋 Copy Link</button>`
      : '';

    const warningsHtml = (j.validationWarnings && j.validationWarnings.length)
      ? `<div class="validation-warnings-list" style="margin-top:8px; margin-bottom:8px; padding:6px 10px;">${j.validationWarnings.map(w => `<div class="warning-item" style="font-size:11px;">⚠️ ${escapeHtml(w)}</div>`).join('')}</div>`
      : '';

    return `
      <article class="job-card" data-job-id="${escapeHtml(j.id)}">
        <div class="job-card-head">
          <div>
            <h3 class="job-title">${escapeHtml(p.title || 'Developer Position')}</h3>
            <div class="job-meta">
              <span>🏢 ${escapeHtml(p.company || 'Company Unspecified')}</span>
              <span>📍 ${escapeHtml(p.location || 'Location Unspecified')}</span>
              <span>💼 ${escapeHtml(p.experience || 'Exp not stated')}</span>
              <span>Source: ${escapeHtml(j.source)}</span>
            </div>
          </div>
          <div style="text-align:right;">
            <span class="rec-badge ${recommendation === 'Apply' ? 'rec-apply' : 'rec-reject'}">
              ${recommendation === 'Apply' ? '✓ Apply' : '✗ Do not apply'} · ${score}%
            </span>
            ${validationScore !== undefined ? `<div style="font-size:11px; color:var(--text-muted); margin-top:3px;">Job validation: ${validationScore}%</div>` : ''}
            ${j.recommendedProfileId ? `<div>Recommended CV: ${escapeHtml(j.ranking?.find(r => r.id === j.recommendedProfileId)?.name || j.recommendedProfileId)}</div>` : ''}
            ${j.rankingRefreshPending ? '<div>Ranking update pending. Refresh to retry.</div>' : ''}
            ${selected.legacyScore !== undefined ? `<div style="font-size:11px; color:var(--text-muted); margin-top:3px;">(Legacy Keyword: ${selected.legacyScore}%)</div>` : ''}
          </div>
        </div>

        <!-- Clear Recommendation Callout with Why & Gaps -->
        <div class="rec-card ${recommendation === 'Apply' ? 'rec-card-apply' : 'rec-card-reject'}">
          <div class="rec-card-title">
            <strong class="rec-decision ${recommendation === 'Apply' ? 'text-apply' : 'text-reject'}">${recommendation}</strong>
            <span class="rec-score-pill">${score}% Match</span>
            ${selected.seniorityLevel ? `<span class="rec-score-pill" style="background:var(--bg-secondary); border:1px solid var(--border-color);">Level: ${escapeHtml(selected.seniorityLevel)}</span>` : ''}
            ${selected.isEligible === false ? `<span class="rec-score-pill" style="background:#fee2e2; color:#b91c1c; border:1px solid #fca5a5; font-weight:600;">⚠️ Ineligible Level</span>` : ''}
            ${selected.breakdown?.roleMatch?.score !== undefined ? `<span class="rec-score-pill" style="background:var(--bg-secondary);">Role: ${selected.breakdown.roleMatch.score}% · Overall: ${score}%</span>` : ''}
            ${selected.confidence ? `<span class="rec-score-pill confidence-pill confidence-${escapeHtml(selected.confidence.level.toLowerCase())}">🎯 ${escapeHtml(selected.confidence.level)} Confidence</span>` : ''}
          </div>
          <div class="rec-why"><strong>Why:</strong> ${escapeHtml(why)}</div>
          ${gaps && gaps !== 'None. All detected skills match profile.' ? `<div class="rec-gaps"><strong>Gaps:</strong> ${escapeHtml(gaps)}</div>` : ''}
        </div>

        ${failureBannerHtml}
        ${unmetHtml}
        ${warningsHtml}
        <div class="skill-pills">${skillsHtml}</div>
        ${explanationHtml}
        <div class="profiles-ranking-strip">${rankingHtml}</div>

        <div class="job-footer">
          <div>
            <span class="status-tag ${statusClass}">${escapeHtml(j.status || 'Needs review')}</span>
            ${scheduledTimeIST ? `<span style="font-size:12px; color:var(--brand-primary); margin-left:8px; font-weight:600;">⏰ Scheduled: ${escapeHtml(scheduledTimeIST)} IST</span>` : ''}
            ${sentTimeIST ? `<span style="font-size:12px; color:var(--color-emerald); margin-left:8px;">✅ Sent: ${escapeHtml(sentTimeIST)} IST</span>` : ''}
          </div>

          <div class="job-actions">
            <button class="btn-primary" onclick="openEmailModal('${j.id}')">
              <span>${j.status === 'Scheduled' ? 'Edit / Reschedule' : j.status === 'Schedule failed' ? '🔁 Retry Schedule' : 'Prepare & Send / Schedule'}</span>
            </button>
            <button class="btn-secondary" onclick="openEditModal('${j.id}')" title="Edit extracted job fields">✏️ Edit</button>
            <button class="btn-secondary" onclick="updateJobStatus('${j.id}', 'Saved')">Save</button>
            <button class="btn-secondary" data-open-pipeline="${escapeHtml(j.id)}">Track application</button>
            ${j.status !== 'Not relevant' ? `<button class="btn-muted" onclick="updateJobStatus('${j.id}', 'Not relevant')" title="Exclude from active pipeline">🚫 Not Relevant</button>` : `<button class="btn-secondary" onclick="updateJobStatus('${j.id}', 'Needs review')">Restore</button>`}
            ${!isSent ? `<button class="btn-danger" onclick="deleteJob('${j.id}')" title="Permanently delete job">🗑️ Delete</button>` : `<span class="locked-sent-tag">🔒 Sent (Protected)</span>`}
            ${jobLinkHtml}
            ${copyLinkHtml}
          </div>
        </div>
      </article>
    `;
  }).join('');
}

// 3. SCHEDULED QUEUE TAB
function renderScheduledQueue() {
  const container = $('scheduledList');
  if (!scheduledJobs.length) {
    container.innerHTML = '<div class="empty-state">No scheduled applications in queue. When reviewing a job, choose "Schedule for Later" to queue it for automated morning delivery!</div>';
    return;
  }

  container.innerHTML = scheduledJobs.map(s => {
    const p = s.parsed || {};
    const scheduledDate = new Date(s.scheduledAt);
    // Show IST time
    const timeIST = s.scheduledAtIST || toISTDisplay(s.scheduledAt);
    const countdown = getCountdownString(scheduledDate);

    return `
      <div class="scheduled-card">
        <div class="scheduled-info">
          <h3>${escapeHtml(p.title || 'Application')} @ ${escapeHtml(p.company || 'Hiring Team')}</h3>
          <div style="font-size:13px; color:var(--text-muted); margin-bottom:4px;">
            To: <strong>${escapeHtml(s.recipient || 'HR Recruiter')}</strong> · CV: ${escapeHtml(s.selectedResumeFile || 'Resume PDF')}
          </div>
          <div class="scheduled-timing">
            <span>📅 Dispatches: <strong>${escapeHtml(timeIST)} IST</strong></span>
            <span class="countdown-badge">${escapeHtml(countdown)}</span>
          </div>
          ${s.status === 'Schedule failed' && s.failureReason
            ? `<div class="failure-banner" style="margin-top:8px;">❌ <strong>Last attempt failed:</strong> ${escapeHtml(s.failureReason)}</div>`
            : ''}
        </div>

        <div style="display:flex; gap:10px;">
          <button class="btn-secondary" onclick="openEmailModal('${s.id}')">Edit Draft</button>
          <button class="btn-danger" onclick="cancelSchedule('${s.id}')">Cancel Schedule</button>
        </div>
      </div>
    `;
  }).join('');
}

function getCountdownString(targetDate) {
  const diffMs = targetDate.getTime() - Date.now();
  if (diffMs <= 0) return 'Sending now...';
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffMins = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
  if (diffHours > 24) {
    const days = Math.floor(diffHours / 24);
    return `In ${days} day(s) ${diffHours % 24}h`;
  }
  return `In ${diffHours}h ${diffMins}m`;
}

// 4. SENT APPLICATIONS TAB
function renderApplicationsTable() {
  const container = $('applicationsTableContainer');
  if (!applications.length) {
    container.innerHTML = '<div class="empty-state">No applications sent yet. Sent emails will appear here with proof of delivery.</div>';
    return;
  }

  container.innerHTML = `
    <table class="apps-table">
      <thead>
        <tr>
          <th>Role & Position</th>
          <th>Company</th>
          <th>Recipient Email</th>
          <th>Attached CV Profile</th>
          <th>Date Sent</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        ${applications.map(a => `
          <tr>
            <td data-label="Role"><strong>${escapeHtml(a.title)}</strong></td>
            <td data-label="Company">${escapeHtml(a.company)}</td>
            <td data-label="Recipient"><code style="font-family:var(--font-mono); font-size:12px;">${escapeHtml(a.recipient)}</code></td>
            <td data-label="CV profile">${escapeHtml(a.profileId || 'Full Stack')}</td>
            <td data-label="Accepted">${escapeHtml(new Date(a.sentAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}</td>
            <td data-label="Status"><span class="status-tag sent">Accepted by provider</span></td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

// 5. SETTINGS TAB
function renderSettingsView(health) {
  const dbInfo = $('setting-db-info');
  if (health.mongoConnected) {
    dbInfo.textContent = '🟢 Connected to MongoDB Atlas Cloud Cluster';
    dbInfo.style.color = '#10b981';
  } else if (health.mongoConfigured) {
    dbInfo.textContent = `🟡 Local Fallback Active (Notice: ${health.mongoError || 'Auth pending'})`;
    dbInfo.style.color = '#f59e0b';
  } else {
    dbInfo.textContent = 'Active: Local Atomic Storage (data.json)';
    dbInfo.style.color = '#64748b';
  }

  const gmailInfo = $('setting-gmail-info');
  if (health.gmailConfigured) {
    gmailInfo.textContent = '🟢 Gmail SMTP Authorized & Ready';
    gmailInfo.style.color = '#10b981';
  } else {
    gmailInfo.textContent = '🔴 Gmail Not Configured in .env';
    gmailInfo.style.color = '#ef4444';
  }

  const tgInfo = $('setting-telegram-info');
  if (health.telegramConfigured) {
    tgInfo.textContent = '🟢 Active Polling @merntech';
    tgInfo.style.color = '#10b981';
  } else {
    tgInfo.textContent = '⚪ Manual Mode Active (Bot Token not set in .env)';
    tgInfo.style.color = '#64748b';
  }

  renderProfiles();
}

function formatFileSize(bytes) {
  if (!bytes || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected PDF file.'));
    reader.readAsDataURL(file);
  });
}

function setProfileUploadStatus(msg, isError = false) {
  const el = $('profileUploadStatus');
  if (!el) return;
  el.textContent = msg;
  el.style.color = isError ? '#dc2626' : '#059669';
}

function renderProfiles() {
  const profilesContainer = $('profilesListContainer');
  if (!profilesContainer) return;
  profilesContainer.innerHTML = profilesList.map(p => {
    const prev = Array.isArray(p.previousVersions) ? p.previousVersions : [];
    const prevHtml = prev.length ? `
      <details class="profile-history">
        <summary>Previous versions (${prev.length})</summary>
        <ul>
          ${prev.map(v => `
            <li>
              <span>${escapeHtml(v.displayName || v.resumeFile)}</span>
              ${v.uploadedAt ? ` · <small>${escapeHtml(new Date(v.uploadedAt).toLocaleDateString())}</small>` : ''}
              ${v.fileAvailable ? `
                <a href="/api/profiles/${encodeURIComponent(p.id)}/pdf?version=${encodeURIComponent(v.resumeFile)}" target="_blank" rel="noopener">View</a>
                <a href="/api/profiles/${encodeURIComponent(p.id)}/pdf?version=${encodeURIComponent(v.resumeFile)}&download=1">Download</a>
              ` : ' <small>(file missing)</small>'}
            </li>`).join('')}
        </ul>
      </details>` : '';

    return `
      <div class="profile-preview-card" data-profile-id="${escapeHtml(p.id)}">
        <div class="profile-card-head">
          <strong>${escapeHtml(p.name)}</strong>
          <span class="profile-badge ${p.isCustom ? 'custom' : 'builtin'}">${p.isCustom ? 'Custom' : 'Built-in'}</span>
        </div>
        <span>PDF: <code>${escapeHtml(p.displayName || 'Not available')}</code>${p.sizeBytes ? ` · ${escapeHtml(formatFileSize(p.sizeBytes))}` : ''}</span>
        <p>${p.fileAvailable ? 'File available' : 'File unavailable'}${p.updatedAt ? ` · Updated ${escapeHtml(new Date(p.updatedAt).toLocaleDateString())}` : ''}</p>
        <div class="profile-card-actions">
          ${p.fileAvailable ? `
            <a class="btn-secondary" href="/api/profiles/${encodeURIComponent(p.id)}/pdf" target="_blank" rel="noopener">View CV</a>
            <a class="btn-secondary" href="/api/profiles/${encodeURIComponent(p.id)}/pdf?download=1">Download CV</a>
          ` : ''}
          <label class="btn-secondary profile-replace-label">
            Replace PDF
            <input type="file" accept=".pdf,application/pdf" class="hidden-file-input" onchange="window.replaceProfilePdf('${escapeHtml(p.id)}', this)">
          </label>
          ${p.isCustom ? `<button type="button" class="btn-secondary btn-danger-outline" onclick="window.deleteCustomProfile('${escapeHtml(p.id)}', '${escapeHtml(p.name)}')">Delete</button>` : ''}
        </div>
        ${prevHtml}
      </div>`;
  }).join('');
}

$('createProfileForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('newProfileName')?.value.trim();
  const file = $('newProfilePdf')?.files?.[0];
  if (!name || name.length < 2) {
    setProfileUploadStatus('Please enter a profile name (at least 2 characters).', true);
    return;
  }
  if (!file || !file.name.toLowerCase().endsWith('.pdf')) {
    setProfileUploadStatus('Please choose a .pdf file.', true);
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    setProfileUploadStatus('PDF exceeds the 10 MB upload limit.', true);
    return;
  }
  const btn = $('createProfileBtn');
  if (btn) btn.disabled = true;
  setProfileUploadStatus('Uploading and validating PDF…');
  try {
    const dataBase64 = await readFileAsBase64(file);
    await api('/api/profiles', {
      method: 'POST',
      body: JSON.stringify({ name, fileName: file.name, mimeType: file.type || 'application/pdf', dataBase64 })
    });
    e.target.reset();
    await loadResource('profiles');
    setProfileUploadStatus(`Created custom CV profile "${name}".`);
    if (typeof showToast === 'function') showToast(`Created CV profile "${name}".`, 'success');
  } catch (err) {
    setProfileUploadStatus(err.message || 'Could not create CV profile.', true);
  } finally {
    if (btn) btn.disabled = false;
  }
});

window.replaceProfilePdf = async (profileId, input) => {
  const file = input?.files?.[0];
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.pdf')) {
    setProfileUploadStatus('Only .pdf files are allowed.', true);
    input.value = '';
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    setProfileUploadStatus('PDF exceeds the 10 MB upload limit.', true);
    input.value = '';
    return;
  }
  setProfileUploadStatus('Replacing PDF and preserving previous version…');
  try {
    const dataBase64 = await readFileAsBase64(file);
    await api(`/api/profiles/${encodeURIComponent(profileId)}/pdf`, {
      method: 'POST',
      body: JSON.stringify({ fileName: file.name, mimeType: file.type || 'application/pdf', dataBase64 })
    });
    await loadResource('profiles');
    setProfileUploadStatus('CV PDF updated. Previous version kept for historical applications.');
    if (typeof showToast === 'function') showToast('CV PDF replaced successfully.', 'success');
  } catch (err) {
    setProfileUploadStatus(err.message || 'Could not replace PDF.', true);
  } finally {
    input.value = '';
  }
};

window.deleteCustomProfile = async (profileId, name) => {
  if (!window.confirm(`Delete custom CV profile "${name}"? Sent or scheduled applications using it cannot be deleted.`)) return;
  try {
    await api(`/api/profiles/${encodeURIComponent(profileId)}`, { method: 'DELETE' });
    await loadResource('profiles');
    setProfileUploadStatus(`Deleted custom CV profile "${name}".`);
    if (typeof showToast === 'function') showToast(`Deleted "${name}".`, 'success');
  } catch (err) {
    setProfileUploadStatus(err.message || 'Could not delete CV profile.', true);
    if (typeof showToast === 'function') showToast(err.message, 'error');
  }
};

// VALIDATION & PREVIEW HANDLERS
let currentValidationResult = null;
let extractionVersion = 0;
let extractionTimer;
let cachedSourceUrl = '';
let cachedSourcePromise;
function jobSourceFor(url) {
  if (!url) return Promise.resolve({ status: 'Using pasted description.' });
  if (url !== cachedSourceUrl) {
    cachedSourceUrl = url;
    cachedSourcePromise = readPublicJobPage(url);
  }
  return cachedSourcePromise;
}
async function previewJobExtraction() {
  const version = ++extractionVersion;
  const text = $('jobText').value.trim();
  const url = $('sourceUrl').value.trim();
  const status = $('extractionStatus');
  const preview = $('extractionPreview');
  if (!text && !url) { status.textContent = 'Paste a description to preview extracted details.'; preview.classList.add('hidden'); return; }
  status.textContent = url ? 'Reading public page and extracting pasted details…' : 'Extracting job details…';
  const source = await jobSourceFor(url);
  if (version !== extractionVersion) return;
  try {
    const result = await api('/api/extract-job', { method: 'POST', body: JSON.stringify({ text, sourceText: source.text || '' }) });
    if (version !== extractionVersion) return;
    const p = result.parsed || {};
    const d = p.details || {};
    const rows = [['Job title', p.title], ['Company', p.company], ['Recruiter', d.recruiterName], ['Email', p.email],
      ['Location', p.location], ['Work mode', d.workMode], ['Experience', p.experience], ['Required skills', p.requiredSkills],
      ['Preferred skills', p.preferredSkills], ['Responsibilities', d.responsibilities], ['Education', d.education],
      ['Languages', d.categories?.languages], ['Frameworks and libraries', d.categories?.frameworks],
      ['Databases', d.categories?.databases], ['Cloud and deployment', d.categories?.cloud],
      ['Domain keywords', d.domainKeywords], ['Application instructions', d.instructions]];
    preview.innerHTML = rows.map(([label, value]) => `<div class="validation-param"><div class="validation-param-label">${escapeHtml(label)}</div><div class="validation-param-val">${escapeHtml(Array.isArray(value) ? value.join(' · ') || 'Not specified' : value || 'Not specified')}</div></div>`).join('');
    preview.classList.remove('hidden');
    status.textContent = [source.status, 'Extraction ready.', ...(result.warnings || [])].join(' ');
  } catch (err) { if (version === extractionVersion) status.textContent = `Could not preview details. ${err.message}`; }
}
for (const id of ['jobText', 'sourceUrl']) $(id)?.addEventListener('input', () => {
  ++extractionVersion;
  clearTimeout(extractionTimer);
  extractionTimer = setTimeout(previewJobExtraction, 500);
});

$('validateBtn')?.addEventListener('click', async () => {
  const errBox = $('quickError');
  errBox.classList.add('hidden');
  errBox.textContent = '';

  const text = $('jobText').value.trim();
  if (!text || text.length < 15) {
    errBox.textContent = 'Please paste a job description first (minimum 35 characters).';
    errBox.classList.remove('hidden');
    return;
  }

  $('validateBtn').disabled = true;
  $('validateBtn').innerHTML = '<span>Validating...</span>';

  try {
    const source = await jobSourceFor($('sourceUrl').value.trim());
    const res = await api('/api/validate', {
      method: 'POST',
      body: JSON.stringify({ text, sourceUrl: $('sourceUrl').value.trim(), sourceText: source.text || '' })
    });

    currentValidationResult = { text, sourceUrl: $('sourceUrl').value.trim(), sourceText: source.text || '', ...res };
    renderValidationPreview(res);
  } catch (err) {
    $('validationPreview').classList.add('hidden');
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  } finally {
    $('validateBtn').disabled = false;
    $('validateBtn').innerHTML = '<span>🔍 Validate & Review</span>';
  }
});

function renderValidationPreview(val) {
  const p = val.parsed || {};
  const box = $('validationPreview');
  box.classList.remove('hidden');

  $('valParamTitle').textContent = p.title || '(Title not detected)';
  $('valParamCompany').textContent = p.company || '(Company not detected)';
  $('valParamExp').textContent = p.experience || '(Exp not stated)';
  $('valParamContact').textContent = p.email || (p.url ? 'Link only' : '(No contact/link)');
  $('valParamLoc').textContent = p.location || '(Location not stated)';
  
  const topProfile = val.ranking?.[0];
  const seniority = topProfile?.seniorityLevel || 'Mid-level';
  const isEligible = topProfile ? topProfile.isEligible : true;

  if ($('valParamLevel')) {
    $('valParamLevel').textContent = seniority;
    $('valParamLevel').style.color = (seniority === 'Intern' || seniority === 'Fresher' || seniority === 'Senior')
      ? '#ef4444' : '#10b981';
  }

  if ($('valParamEligibility')) {
    $('valParamEligibility').textContent = isEligible ? '✅ Eligible' : '❌ Not Eligible (Do Not Apply)';
    $('valParamEligibility').style.color = isEligible ? '#10b981' : '#ef4444';
  }

  $('valParamMatch').textContent = topProfile
    ? `${topProfile.name} (${topProfile.score}% · ${topProfile.recommendation})`
    : '—';

  $('validationQualityBadge').textContent = `Quality: ${val.checks?.qualityScore || 50}%`;

  const skillsContainer = $('valSkillsContainer');
  const reqSkills = (p.requiredSkills || []).map(s => `<span class="skill-pill required-matched">Req: ${escapeHtml(s)}</span>`).join(' ');
  const prefSkills = (p.preferredSkills || []).map(s => `<span class="skill-pill preferred-matched">Pref: ${escapeHtml(s)}</span>`).join(' ');
  const genSkills = (p.skills || []).map(s => `<span class="skill-pill">${escapeHtml(s)}</span>`).join(' ');
  skillsContainer.innerHTML = (reqSkills || prefSkills) ? `${reqSkills} ${prefSkills}` : genSkills || '<span style="color:var(--text-muted); font-size:12px;">No skills detected</span>';

  const warningsList = $('valWarningsList');
  if (val.warnings && val.warnings.length) {
    warningsList.classList.remove('hidden');
    warningsList.innerHTML = val.warnings.map(w => `<div class="warning-item">⚠️ ${escapeHtml(w)}</div>`).join('');
  } else {
    warningsList.classList.add('hidden');
    warningsList.innerHTML = '';
  }

  $('valSuccessBanner').classList.toggle('hidden', Boolean(val.warnings && val.warnings.length));
}

$('closeValidationBtn')?.addEventListener('click', () => {
  $('validationPreview').classList.add('hidden');
});
$('discardValidationBtn')?.addEventListener('click', () => {
  $('validationPreview').classList.add('hidden');
  $('jobText').value = '';
  $('sourceUrl').value = '';
});

$('approveValidationBtn')?.addEventListener('click', async () => {
  if (!currentValidationResult) return;
  $('approveValidationBtn').disabled = true;
  try {
    const job = await api('/api/analyze', {
      method: 'POST',
      body: JSON.stringify({
        text: currentValidationResult.text,
        sourceUrl: currentValidationResult.sourceUrl,
        sourceText: currentValidationResult.sourceText
      })
    });
    $('validationPreview').classList.add('hidden');
    $('jobText').value = '';
    $('sourceUrl').value = '';
    await refresh();
    showToast('Job approved and added to your pipeline.', 'success');
    openEmailModal(job.id);
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    $('approveValidationBtn').disabled = false;
  }
});

// QUICK ANALYZE HANDLER (Direct Save & Email)
$('analyzeBtn').addEventListener('click', async () => {
  const errBox = $('quickError');
  errBox.classList.add('hidden');
  errBox.textContent = '';

  const text = $('jobText').value.trim();
  if (text.length < 10) {
    errBox.textContent = 'Please paste the job posting details first.';
    errBox.classList.remove('hidden');
    return;
  }

  $('analyzeBtn').disabled = true;
  $('analyzeBtn').innerHTML = '<span>Validating & Saving...</span>';

  try {
    const source = await jobSourceFor($('sourceUrl').value.trim());
    const job = await api('/api/analyze', {
      method: 'POST',
      body: JSON.stringify({ text, sourceUrl: $('sourceUrl').value.trim(), sourceText: source.text || '' })
    });
    $('jobText').value = '';
    $('sourceUrl').value = '';
    await refresh();

    if (job.duplicate) {
      showToast('This job is already in your pipeline.', 'warning');
    } else {
      showToast('Job parsed & added to your pipeline.', 'success');
    }
    openEmailModal(job.id);
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  } finally {
    $('analyzeBtn').disabled = false;
    $('analyzeBtn').innerHTML = '<span>⚡ Direct Save & Email</span>';
  }
});

// SEARCH & FILTERS
$('jobSearch')?.addEventListener('input', renderJobFeed);
$('statusFilter')?.addEventListener('change', renderJobFeed);
$('sortFilter')?.addEventListener('change', renderJobFeed);
$('refreshBtn')?.addEventListener('click', refresh);

// EMAIL MODAL LOGIC
let draftGeneration = 0;
let draftProfileId = '';
let draftBaseline = '';
let draftHasSavedContent = false;
function draftContents() { return JSON.stringify(['emailSubject', 'emailBody', 'coverLetter'].map(id => $(id).value)); }
window.openEmailModal = async id => {
  const j = jobs.find(x => x.id === id);
  if (!j) return;
  currentJobId = id;

  const p = j.parsed || {};
  $('modalJobSubtitle').textContent = `${p.title || 'Position'} @ ${p.company || 'Company'} · Source: ${j.source}`;

  $('profileSelect').innerHTML = profilesList.map(pr => `
    <option value="${pr.id}" ${pr.id === j.selectedProfileId ? 'selected' : ''}>${escapeHtml(pr.name)}${pr.id === j.recommendedProfileId ? ' · Recommended' : ''}</option>
  `).join('');

  $('toEmail').value = j.recipient || p.email || '';
  $('emailSubject').value = j.emailDraft?.subject || '';
  $('emailBody').value = j.emailDraft?.body || '';
  $('coverLetter').value = j.emailDraft?.coverLetter || '';
  draftProfileId = $('profileSelect').value;
  draftBaseline = draftContents();
  draftHasSavedContent = Boolean(j.emailDraft?.subject || j.emailDraft?.body || j.emailDraft?.coverLetter);

  setAttachmentLabel();
  $('modalError').classList.add('hidden');

  // Reset to Send Now mode by default unless already scheduled
  if (j.status === 'Scheduled' && j.scheduledAt) {
    setSendMode('schedule');
    $('scheduleDateTime').value = formatDateTimeLocal(new Date(j.scheduledAt));
  } else {
    setSendMode('now');
    // Pre-populate datetime picker with Tomorrow 9:30 AM
    $('scheduleDateTime').value = formatDateTimeLocal(getTomorrowMorning());
  }

  activateDialog('modal', '#toEmail');
  if (!j.emailDraft?.subject && !j.emailDraft?.body) await generateDraft(id, $('profileSelect').value);
};

function setAttachmentLabel() {
  const selId = $('profileSelect').value;
  const match = profilesList.find(p => p.id === selId);
  $('attachmentName').textContent = match?.displayName || 'Resume PDF';
}

async function generateDraft(jobId, targetId) {
  const generation = ++draftGeneration;
  const fields = ['emailSubject', 'emailBody', 'coverLetter', 'actionBtn', 'saveDraftBtn'];
  fields.forEach(id => { $(id).disabled = true; });
  try {
    const res = await api(`/api/jobs/${encodeURIComponent(jobId)}/generate-email`, {
      method: 'POST',
      body: JSON.stringify({ profileId: targetId })
    });
    if (generation !== draftGeneration || currentJobId !== jobId) return;
    $('emailSubject').value = res.subject || '';
    $('emailBody').value = res.body || '';
    $('coverLetter').value = res.coverLetter || '';
    draftProfileId = targetId;
    draftBaseline = draftContents();
    return true;
  } catch (err) {
    if (generation === draftGeneration) {
      showToast(`Could not generate draft. ${err.message}`, 'error');
    }
    return false;
  } finally {
    if (generation === draftGeneration) fields.forEach(id => { $(id).disabled = false; });
  }
}

$('profileSelect').addEventListener('change', async () => {
  const selected = $('profileSelect').value;
  if ((draftHasSavedContent || draftContents() !== draftBaseline) && !window.confirm('Replace your current draft with a draft for this CV?')) {
    $('profileSelect').value = draftProfileId;
    return;
  }
  setAttachmentLabel();
  if (currentJobId && !(await generateDraft(currentJobId, selected))) { $('profileSelect').value = draftProfileId; setAttachmentLabel(); }
});
$('regenerateDraftBtn')?.addEventListener('click', async () => {
  if (!currentJobId) return;
  if ((draftHasSavedContent || draftContents() !== draftBaseline) && !window.confirm('Replace your current draft with a new generated draft?')) return;
  await generateDraft(currentJobId, $('profileSelect').value);
});

$('saveDraftBtn').addEventListener('click', async () => {
  if (!currentJobId) return;
  $('saveDraftBtn').disabled = true;
  try {
    const saved = await api(`/api/jobs/${encodeURIComponent(currentJobId)}/email`, { method: 'POST', body: JSON.stringify({
      profileId: $('profileSelect').value, to: $('toEmail').value.trim(), subject: $('emailSubject').value,
      body: $('emailBody').value, coverLetter: $('coverLetter').value
    }) });
    const index = jobs.findIndex(j => j.id === currentJobId);
    if (index >= 0) jobs[index] = { ...jobs[index], ...saved };
    draftBaseline = draftContents();
    draftHasSavedContent = true;
    showToast('Application draft saved.', 'success');
  } catch (err) { showToast(err.message, 'error'); }
  finally { $('saveDraftBtn').disabled = false; }
});

// Scheduling Mode Toggle
function setSendMode(mode) {
  sendMode = mode;
  $('btn-mode-now').classList.toggle('active', mode === 'now');
  $('btn-mode-schedule').classList.toggle('active', mode === 'schedule');
  $('scheduleOptionsContainer').classList.toggle('hidden', mode === 'now');

  if (mode === 'now') {
    $('actionBtnText').textContent = 'Send Email with Gmail';
  } else {
    const dateVal = $('scheduleDateTime').value;
    const formatted = dateVal ? new Date(dateVal).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Future Time';
    $('actionBtnText').textContent = `Schedule Email (${formatted})`;
  }
}

$('btn-mode-now').addEventListener('click', () => setSendMode('now'));
$('btn-mode-schedule').addEventListener('click', () => setSendMode('schedule'));

$('scheduleDateTime').addEventListener('change', () => {
  if (sendMode === 'schedule') {
    const dateVal = $('scheduleDateTime').value;
    const formatted = dateVal ? new Date(dateVal).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Future Time';
    $('actionBtnText').textContent = `Schedule Email (${formatted})`;
  }
});

// Quick Chips for Time Selection
function getTomorrowMorning() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 30, 0, 0);
  return d;
}

function getTomorrowMidday() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(14, 0, 0, 0);
  return d;
}

function getInTwoHours() {
  const d = new Date();
  d.setHours(d.getHours() + 2);
  return d;
}

function formatDateTimeLocal(date) {
  const pad = n => String(n).padStart(2, '0');
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

$('chip-tomorrow-morning').addEventListener('click', () => {
  $('scheduleDateTime').value = formatDateTimeLocal(getTomorrowMorning());
  setSendMode('schedule');
});

$('chip-tomorrow-midday').addEventListener('click', () => {
  $('scheduleDateTime').value = formatDateTimeLocal(getTomorrowMidday());
  setSendMode('schedule');
});

$('chip-in-two-hours').addEventListener('click', () => {
  $('scheduleDateTime').value = formatDateTimeLocal(getInTwoHours());
  setSendMode('schedule');
});

// Modal Actions: Submit (Send Now or Schedule)
$('actionBtn').addEventListener('click', async () => {
  const errBox = $('modalError');
  errBox.classList.add('hidden');
  errBox.textContent = '';

  const to = $('toEmail').value.trim();
  const subject = $('emailSubject').value.trim();
  const body = $('emailBody').value;
  const profileId = $('profileSelect').value;

  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    const valMsg = 'Please enter a valid recruiter email address.';
    errBox.textContent = valMsg;
    errBox.classList.remove('hidden');
    showToast(valMsg, 'warning');
    return;
  }

  $('actionBtn').disabled = true;

  try {
    if (sendMode === 'now') {
      $('actionBtnText').textContent = 'Sending with Gmail...';
      await api(`/api/jobs/${currentJobId}/send`, {
        method: 'POST',
        body: JSON.stringify({ to, subject, body, profileId })
      });
      closeModal();
      await refresh();
      showToast('Email accepted by the provider. Inbox delivery is not confirmed.', 'success');
    } else {
      $('actionBtnText').textContent = 'Queuing Schedule...';
      const scheduledAt = new Date($('scheduleDateTime').value);
      if (isNaN(scheduledAt.getTime()) || scheduledAt <= new Date()) {
        throw new Error('Please select a valid future date and time for scheduling.');
      }
      await api(`/api/jobs/${currentJobId}/schedule`, {
        method: 'POST',
        body: JSON.stringify({ to, subject, body, profileId, scheduledAt: scheduledAt.toISOString() })
      });
      closeModal();
      await refresh();
      showToast(`Email scheduled successfully for ${formatScheduleToastDate(scheduledAt)}.`, 'success');
    }
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
    showToast(sendMode === 'schedule' ? 'The email could not be scheduled. Review the message and try again.' : 'The email could not be sent. Check the error details and email configuration.', 'error');
  } finally {
    $('actionBtn').disabled = false;
    setSendMode(sendMode);
  }
});

function closeModal() {
  deactivateDialog('modal');
}

$('closeModal').addEventListener('click', closeModal);
$('cancelSend').addEventListener('click', closeModal);

// Helper Actions
window.updateJobStatus = async (id, status) => {
  try {
    await api(`/api/jobs/${id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status })
    });
    await refresh();
    showToast(`Job status updated to "${status}".`, 'info');
  } catch (err) {
    showToast(err.message, 'error');
  }
};

window.cancelSchedule = async id => {
  const j = jobs.find(x => x.id === id);
  const title = j?.parsed?.title || 'this position';

  const confirmed = await showConfirmDialog({
    title: 'Cancel Scheduled Email?',
    message: `Are you sure you want to cancel the scheduled email for "${title}"?`,
    detail: 'The job status will revert to "Saved" so you can review or dispatch it later.',
    confirmText: 'Yes, Cancel Schedule',
    cancelText: 'Keep Scheduled',
    isDanger: false
  });

  if (!confirmed) return;

  try {
    await api(`/api/jobs/${id}/cancel-schedule`, { method: 'POST' });
    showToast('Scheduled email cancelled.', 'info');
    await refresh();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

// EDIT MODAL ACTIONS
window.openEditModal = id => {
  const j = jobs.find(x => x.id === id);
  if (!j) return;
  const p = j.parsed || {};
  $('editJobId').value = j.id;
  $('editTitle').value = p.title || '';
  $('editCompany').value = p.company || '';
  $('editLocation').value = p.location || '';
  $('editExperience').value = p.experience || '';
  $('editEmail').value = p.email || j.recipient || '';
  $('editUrl').value = p.url || j.sourceUrl || '';
  $('editSkills').value = (p.skills || []).join(', ');
  $('editModalError').classList.add('hidden');
  activateDialog('editModal', '#editTitle');
};

function closeEditModal() {
  deactivateDialog('editModal');
}

$('closeEditModal')?.addEventListener('click', closeEditModal);
$('cancelEdit')?.addEventListener('click', closeEditModal);

$('saveEditBtn')?.addEventListener('click', async () => {
  const id = $('editJobId').value;
  const title = $('editTitle').value.trim();
  const company = $('editCompany').value.trim();
  const location = $('editLocation').value.trim();
  const experience = $('editExperience').value.trim();
  const email = $('editEmail').value.trim();
  const url = $('editUrl').value.trim();
  const skills = $('editSkills').value.split(',').map(s => s.trim()).filter(Boolean);

  $('saveEditBtn').disabled = true;
  try {
    await api(`/api/jobs/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ title, company, location, experience, email, url, skills })
    });
    closeEditModal();
    await refresh();
    showToast('Job details updated & match recalculated.', 'success');
  } catch (err) {
    $('editModalError').textContent = err.message;
    $('editModalError').classList.remove('hidden');
  } finally {
    $('saveEditBtn').disabled = false;
  }
});

// DELETE JOB ACTION (Professional Confirmation Dialog)
window.deleteJob = async id => {
  const j = jobs.find(x => x.id === id);
  if (j && (j.status === 'Email sent' || j.sentAt)) {
    showToast('Sent applications cannot be deleted from the job pipeline.', 'warning');
    return;
  }

  const title = j?.parsed?.title || 'this job';
  const isScheduled = j?.status === 'Scheduled';

  const confirmed = await showConfirmDialog({
    title: `Delete "${title}"?`,
    message: `Are you sure you want to permanently delete "${title}"?`,
    detail: isScheduled
      ? '⚠️ Warning: This job has a pending email scheduled. Deleting this job will immediately cancel the scheduled dispatch.'
      : 'This will remove the job from your MongoDB pipeline. This action cannot be undone.',
    confirmText: 'Delete Job',
    cancelText: 'Cancel',
    isDanger: true
  });

  if (!confirmed) return;

  try {
    await api(`/api/jobs/${id}`, { method: 'DELETE' });
    showToast(`"${title}" was permanently deleted.`, 'success');
    await refresh();
  } catch (err) {
    if (err.message && err.message.includes('Sent applications cannot be deleted')) {
      showToast('Sent applications cannot be deleted from the job pipeline.', 'warning');
    } else {
      showToast(`Failed to delete: ${err.message}`, 'error');
    }
  }
};

// RECONCILE AMBIGUOUS JOB (Audit Log Action)
window.reconcileJob = async (id, action) => {
  try {
    const res = await api('/api/scheduler/reconcile', {
      method: 'POST',
      body: JSON.stringify({ jobId: id, action })
    });
    showToast(res.message || 'Application reconciled successfully.', 'success');
    await refresh();
  } catch (err) {
    showToast(`Reconciliation error: ${err.message}`, 'error');
  }
};

// COPY JOB LINK
window.copyJobLink = async (url) => {
  if (!url) {
    showToast('No job link available to copy.', 'warning');
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    showToast('Job link copied to clipboard.', 'success');
  } catch {
    showToast('Could not copy to clipboard automatically. Please copy manually: ' + url, 'info', 6000);
  }
};

// Initial Load
refresh();

// Periodic live countdown updater (every 30s)
setInterval(() => {
  if (currentTab === 'scheduled') renderScheduledQueue();
}, 30000);
