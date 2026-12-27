let jobs = [];
let scheduledJobs = [];
let applications = [];
let profilesList = [];
let applicantName = 'Workspace User';
let currentTab = 'dashboard';
let activeStageFilter = 'all';
let sendMode = 'now';
let currentJobId = null;
let activeDialogId = null;
let dialogReturnFocus = null;

const $ = id => document.getElementById(id);
const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ── Accessible Dialog Helpers ──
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
    const ret = dialogReturnFocus;
    dialogReturnFocus = null;
    if (ret?.isConnected) ret.focus();
  }
}

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (activeDialogId) {
      event.preventDefault();
      if (activeDialogId === 'confirmModal') $('confirmCancelBtn')?.click();
      else if (activeDialogId === 'editModal') closeEditModal();
      else if (activeDialogId === 'pipelineModal') closePipelineModal();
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

// ── Toasts & Confirmation Dialog ──
function showToast(message, type = 'info', duration = 3500) {
  const container = $('toastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast-card toast-${type}`;
  toast.innerHTML = `<div class="toast-body">${escapeHtml(message)}</div><button type="button" class="toast-close-btn" aria-label="Dismiss">✕</button>`;
  const dismiss = () => {
    clearTimeout(timer);
    toast.classList.add('toast-hiding');
    setTimeout(() => toast.remove(), 220);
  };
  toast.querySelector('.toast-close-btn').addEventListener('click', dismiss);
  container.appendChild(toast);
  const timer = setTimeout(dismiss, duration);
}

function showConfirmDialog({ title = 'Confirm Action', message = 'Are you sure?', detail = '', confirmText = 'Confirm', cancelText = 'Cancel', isDanger = true }) {
  return new Promise(resolve => {
    $('confirmTitle').textContent = title;
    $('confirmMessage').textContent = message;
    const detailEl = $('confirmDetail');
    if (detail) { detailEl.textContent = detail; detailEl.classList.remove('hidden'); }
    else { detailEl.classList.add('hidden'); }

    const okBtn = $('confirmOkBtn');
    okBtn.textContent = confirmText;
    okBtn.className = isDanger ? 'btn btn-danger' : 'btn btn-primary';
    const cancelBtn = $('confirmCancelBtn');
    cancelBtn.textContent = cancelText;

    activateDialog('confirmModal', '#confirmCancelBtn');
    const cleanup = result => {
      deactivateDialog('confirmModal');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      resolve(result);
    };
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
  });
}

// ── API Client & Helpers ──
let csrfToken = '';

async function api(url, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  if (isMutation && csrfToken) {
    headers['X-CSRF-Token'] = csrfToken;
  }
  const res = await fetch(url, {
    ...options,
    credentials: 'same-origin',
    headers
  });
  if (res.status === 401 && !String(url).startsWith('/api/auth/')) {
    window.location.replace('/login.html');
    throw new Error('Authentication required');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'Request failed');
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function toISTDisplay(isoString) {
  if (!isoString) return '';
  return new Date(isoString).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true
  });
}

function formatDateShort(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', month: 'short', day: 'numeric', year: 'numeric' });
}

function formatFileSize(bytes) {
  if (!bytes || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getCountdownString(targetDate) {
  const diffMs = targetDate.getTime() - Date.now();
  if (diffMs <= 0) return 'Due now';
  const hours = Math.floor(diffMs / 3600000);
  const mins = Math.floor((diffMs % 3600000) / 60000);
  if (hours >= 24) return `In ${Math.floor(hours / 24)}d ${hours % 24}h`;
  return `In ${hours}h ${mins}m`;
}

function sectionError(id, message) {
  const el = $(id);
  if (!el) return;
  el.innerHTML = `<div class="empty-state"><span>${escapeHtml(message)}</span><button type="button" class="btn btn-secondary btn-sm" onclick="refresh()">Retry</button></div>`;
}

function renderSkeletons(id, kind = 'row', count = 3) {
  const el = $(id);
  if (!el) return;
  el.innerHTML = Array.from({ length: count }, () => `<div class="skeleton-${kind}"></div>`).join('');
}

// ── Sidebar & Navigation ──
const tabTitles = {
  dashboard: 'Dashboard',
  discover: 'Discover Jobs',
  feed: 'All Jobs',
  applications: 'Applications',
  scheduled: 'Scheduled Emails',
  profiles: 'CV Profiles',
  settings: 'Settings'
};

function toggleSidebar() {
  const open = !$('appSidebar')?.classList.contains('open');
  $('appSidebar')?.classList.toggle('open', open);
  $('sidebarOverlay')?.classList.toggle('active', open);
  $('sidebarToggleBtn')?.setAttribute('aria-expanded', String(open));
  $('sidebarCloseBtn')?.setAttribute('aria-expanded', String(open));
  if (open) $('sidebarCloseBtn')?.focus();
}

function closeSidebar() {
  $('appSidebar')?.classList.remove('open');
  $('sidebarOverlay')?.classList.remove('active');
  $('sidebarToggleBtn')?.setAttribute('aria-expanded', 'false');
  $('sidebarCloseBtn')?.setAttribute('aria-expanded', 'false');
}

$('sidebarToggleBtn')?.addEventListener('click', toggleSidebar);
$('sidebarCloseBtn')?.addEventListener('click', closeSidebar);
$('sidebarOverlay')?.addEventListener('click', closeSidebar);
$('topbarRefreshBtn')?.addEventListener('click', refresh);

window.switchTab = tabId => {
  currentTab = tabId;
  document.querySelectorAll('.nav-tab[data-tab]').forEach(btn => {
    const active = btn.dataset.tab === tabId;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  document.querySelectorAll('.tab-view').forEach(view => {
    view.classList.toggle('active', view.id === `view-${tabId}`);
  });
  if ($('currentViewTitle')) $('currentViewTitle').textContent = tabTitles[tabId] || 'Dashboard';
  closeSidebar();

  if (tabId === 'feed') renderJobFeed();
  if (tabId === 'applications') renderApplicationsView();
  if (tabId === 'scheduled') renderScheduledQueue();
  if (tabId === 'profiles') renderProfiles();
};

window.openDiscover = () => {
  switchTab('discover');
  requestAnimationFrame(() => $('jobText')?.focus());
};

document.querySelectorAll('.nav-tab[data-tab]').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// ── Data Loading ──
let refreshSequence = 0;
let lastHealth = null;
const resourceState = {};

async function refresh() {
  const sequence = ++refreshSequence;
  const resources = {
    health: ['/api/health', []],
    profiles: ['/api/profiles', ['profilesListContainer']],
    jobs: ['/api/jobs', ['recentJobs', 'jobsFeedContainer', 'pendingActionsList']],
    scheduled: ['/api/scheduled', ['scheduledList']],
    applications: ['/api/applications', ['applicationsTableContainer']]
  };

  const load = async (name, [url, sections]) => {
    resourceState[name] = 'loading';
    sections.forEach(id => {
      const el = $(id);
      if (!el) return;
      el.setAttribute('aria-busy', 'true');
      if (name === 'jobs' && id === 'jobsFeedContainer' && !jobs.length) renderSkeletons(id, 'card', 2);
      if (name === 'profiles' && !profilesList.length) renderSkeletons(id, 'card', 2);
    });

    try {
      const data = await api(url, { signal: AbortSignal.timeout(15000) });
      if (sequence !== refreshSequence) return;
      resourceState[name] = 'ready';

      if (name === 'health') {
        lastHealth = data;
        applicantName = data.applicantName || 'Workspace User';
        if ($('sidebarUserName')) $('sidebarUserName').textContent = applicantName;
        if ($('userAvatar')) {
          $('userAvatar').textContent = applicantName.split(' ').filter(Boolean).map(n => n[0]).join('').slice(0, 2).toUpperCase() || 'JF';
        }
        renderSettingsView(data);
      } else if (name === 'profiles') {
        profilesList = Array.isArray(data) ? data : [];
        renderProfiles();
      } else if (name === 'jobs') {
        jobs = Array.isArray(data) ? data : [];
        if ($('badge-jobs')) $('badge-jobs').textContent = jobs.length;
        renderDashboard();
        renderJobFeed();
        renderApplicationsView();
      } else if (name === 'scheduled') {
        scheduledJobs = Array.isArray(data) ? data : [];
        if ($('badge-scheduled')) $('badge-scheduled').textContent = scheduledJobs.length;
        renderScheduledQueue();
        if (resourceState.jobs === 'ready') { renderDashboard(); renderApplicationsView(); }
      } else if (name === 'applications') {
        applications = Array.isArray(data) ? data : [];
        const sentCount = jobs.filter(j => j.status === 'Email sent' || j.sentAt).length || applications.length;
        if ($('badge-apps')) $('badge-apps').textContent = sentCount;
        renderApplicationsView();
        if (resourceState.jobs === 'ready') renderDashboard();
      }
    } catch (err) {
      if (sequence !== refreshSequence) return;
      resourceState[name] = 'error';
      sections.forEach(id => sectionError(id, `Could not load ${name}. ${err.message}`));
      if (name === 'jobs') {
        ['stat-total-jobs', 'stat-recommended', 'stat-sent-apps'].forEach(id => { if ($(id)) $(id).textContent = '—'; });
      }
      if (name === 'scheduled' && $('stat-scheduled-apps')) $('stat-scheduled-apps').textContent = '—';
      if (name === 'health') renderSettingsError();
    } finally {
      if (sequence === refreshSequence) {
        sections.forEach(id => $(id)?.setAttribute('aria-busy', 'false'));
      }
    }
  };

  await Promise.allSettled(Object.entries(resources).map(([name, spec]) => load(name, spec)));
  if (sequence === refreshSequence) {
    const trackedCount = jobs.filter(j => mapPipelineDisplayStage(j) !== null).length;
    if ($('badge-apps')) $('badge-apps').textContent = trackedCount;
  }
}

// ── Domain Helpers ──
function isRecommendedJob(job) {
  const best = job.ranking?.[0];
  if (!best) return false;
  return best.recommendation === 'Apply' && best.isEligible !== false;
}

function mapPipelineDisplayStage(job) {
  const pStage = job.pipeline?.stage;
  if (pStage === 'Offer') return 'Offer';
  if (pStage === 'Interview') return 'Interview';
  if (pStage === 'Rejected' || pStage === 'Withdrawn') return 'Rejected';
  if (job.status === 'Email sent' || job.sentAt || pStage === 'Applied' || pStage === 'Follow-up Due') return 'Email sent';
  if (job.status === 'Scheduled') return 'Scheduled';
  if (job.status === 'Saved' || pStage === 'Shortlisted' || pStage === 'Ready to Apply') return 'Saved';
  return null;
}

function stageBadgeClass(stage) {
  if (stage === 'Offer' || stage === 'Email sent') return 'badge-success';
  if (stage === 'Interview' || stage === 'Scheduled') return 'badge-accent';
  if (stage === 'Rejected' || stage === 'Schedule failed') return 'badge-danger';
  if (stage === 'Ambiguous' || stage === 'Follow-up Due') return 'badge-warning';
  return 'badge-neutral';
}

function profileNameById(id) {
  if (!id) return '—';
  const found = profilesList.find(p => p.id === id);
  return found ? found.name : id;
}

function workModeFor(job) {
  const wm = job.parsed?.details?.workMode;
  if (wm) return wm;
  const loc = String(job.parsed?.location || '').toLowerCase();
  if (loc.includes('remote')) return 'Remote';
  if (loc.includes('hybrid')) return 'Hybrid';
  if (loc.includes('on-site') || loc.includes('onsite')) return 'On-site';
  return 'Not specified';
}

// ── 1. Dashboard ──
function renderDashboard() {
  const recommendedCount = jobs.filter(isRecommendedJob).length;
  const sentCount = jobs.filter(j => j.status === 'Email sent' || j.sentAt).length;
  const scheduledCount = resourceState.scheduled === 'ready' ? scheduledJobs.length : '—';

  $('stat-total-jobs').textContent = resourceState.jobs === 'ready' ? jobs.length : '—';
  $('stat-recommended').textContent = resourceState.jobs === 'ready' ? recommendedCount : '—';
  $('stat-scheduled-apps').textContent = scheduledCount;
  $('stat-sent-apps').textContent = resourceState.jobs === 'ready' ? sentCount : '—';

  // Recent Jobs (top 5)
  const recentJobsEl = $('recentJobs');
  if (!jobs.length) {
    recentJobsEl.innerHTML = `<div class="empty-state"><span>No jobs added yet.</span><button type="button" class="btn btn-primary btn-sm" onclick="openDiscover()">Add your first job</button></div>`;
  } else {
    recentJobsEl.innerHTML = jobs.slice(0, 5).map(j => {
      const p = j.parsed || {};
      const best = j.ranking?.[0] || {};
      const score = best.score ?? 0;
      const badgeCls = score >= 70 ? 'badge-success' : score >= 45 ? 'badge-accent' : 'badge-neutral';
      return `
        <div class="list-row">
          <div class="list-row-info">
            <div class="list-row-title">${escapeHtml(p.title || 'Untitled Position')}</div>
            <div class="list-row-meta">${escapeHtml(p.company || 'Unknown company')} · ${escapeHtml(p.location || 'Location not specified')}</div>
          </div>
          <div class="list-row-right">
            <span class="badge ${badgeCls}">${score}%</span>
            <button type="button" class="btn btn-secondary btn-sm" onclick="openEmailModal('${escapeHtml(j.id)}')">Review</button>
          </div>
        </div>`;
    }).join('');
  }

  // Application Activity (recent scheduled + sent, top 5)
  const activityEl = $('recentActivity');
  if (resourceState.scheduled !== 'ready' || resourceState.applications !== 'ready') {
    if (resourceState.scheduled === 'error' || resourceState.applications === 'error') {
      sectionError('recentActivity', 'Could not load recent activity.');
    }
  } else {
    const items = [
      ...scheduledJobs.map(s => ({
        kind: 'Scheduled',
        title: s.parsed?.title || 'Job Application',
        company: s.parsed?.company || 'Company',
        at: s.scheduledAt,
        badge: 'badge-accent'
      })),
      ...applications.map(a => ({
        kind: 'Email sent',
        title: a.title || 'Job Application',
        company: a.company || 'Company',
        at: a.sentAt,
        badge: 'badge-success'
      }))
    ].sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0)).slice(0, 5);

    if (!items.length) {
      activityEl.innerHTML = `<div class="empty-state"><span>No application activity yet.</span></div>`;
    } else {
      activityEl.innerHTML = items.map(item => `
        <div class="list-row">
          <div class="list-row-info">
            <div class="list-row-title">${escapeHtml(item.title)}</div>
            <div class="list-row-meta">${escapeHtml(item.company)} · ${escapeHtml(formatDateShort(item.at))}</div>
          </div>
          <span class="badge ${item.badge}">${escapeHtml(item.kind)}</span>
        </div>`).join('');
    }
  }

  // Pending Actions (failed/ambiguous dispatches & upcoming follow-ups)
  const pendingEl = $('pendingActionsList');
  const today = new Date().toISOString().slice(0, 10);
  const actions = [];

  jobs.forEach(j => {
    const p = j.parsed || {};
    if (j.status === 'Schedule failed') {
      actions.push({
        title: p.title || 'Application',
        meta: `${p.company || 'Company'} · Scheduled email failed`,
        badge: 'Needs retry',
        badgeClass: 'badge-danger',
        actionHtml: `<button type="button" class="btn btn-primary btn-sm" onclick="openEmailModal('${escapeHtml(j.id)}')">Retry</button>`
      });
    } else if (j.status === 'Ambiguous') {
      actions.push({
        title: p.title || 'Application',
        meta: `${p.company || 'Company'} · Check Gmail Sent folder to confirm delivery`,
        badge: 'Verify send',
        badgeClass: 'badge-warning',
        actionHtml: `<button type="button" class="btn btn-secondary btn-sm" onclick="reconcileJob('${escapeHtml(j.id)}', 'confirm_delivered')">Confirm sent</button>`
      });
    } else if (j.pipeline?.followUpAt && ['Applied', 'Follow-up Due', 'Interview'].includes(j.pipeline.stage)) {
      const overdue = j.pipeline.followUpAt <= today;
      actions.push({
        title: p.title || 'Application',
        meta: `${p.company || 'Company'} · Follow-up ${j.pipeline.followUpAt}`,
        badge: overdue ? 'Due' : 'Follow-up',
        badgeClass: overdue ? 'badge-warning' : 'badge-neutral',
        actionHtml: `<button type="button" class="btn btn-secondary btn-sm" onclick="openPipelineModal('${escapeHtml(j.id)}')">Update</button>`
      });
    }
  });

  if (!actions.length) {
    pendingEl.innerHTML = `<div class="empty-state"><span>You're all caught up — no pending actions right now.</span></div>`;
  } else {
    pendingEl.innerHTML = actions.slice(0, 6).map(a => `
      <div class="list-row">
        <div class="list-row-info">
          <div class="list-row-title">${escapeHtml(a.title)}</div>
          <div class="list-row-meta">${escapeHtml(a.meta)}</div>
        </div>
        <div class="list-row-right">
          <span class="badge ${a.badgeClass}">${escapeHtml(a.badge)}</span>
          ${a.actionHtml}
        </div>
      </div>`).join('');
  }
}

// ── 2. All Jobs Feed ──
function renderJobFeed() {
  const container = $('jobsFeedContainer');
  if (!container) return;
  const query = ($('jobSearch')?.value || '').toLowerCase().trim();
  const recFilter = $('recFilter')?.value || 'all';
  const statusFilter = $('statusFilter')?.value || 'all';
  const sortFilter = $('sortFilter')?.value || 'score';

  let filtered = [...jobs];
  if (query) {
    filtered = filtered.filter(j => {
      const p = j.parsed || {};
      return `${p.title} ${p.company} ${p.location} ${(p.skills || []).join(' ')}`.toLowerCase().includes(query);
    });
  }
  if (recFilter !== 'all') {
    filtered = filtered.filter(j => (j.ranking?.[0]?.recommendation || 'Do not apply') === recFilter);
  }
  if (statusFilter !== 'all') {
    filtered = filtered.filter(j => j.status === statusFilter);
  }
  if (sortFilter === 'score') filtered.sort((a, b) => (b.ranking?.[0]?.score || 0) - (a.ranking?.[0]?.score || 0));
  else filtered.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  if (!filtered.length) {
    container.innerHTML = `<div class="empty-state"><span>No jobs match your current filters.</span>${!jobs.length ? `<button type="button" class="btn btn-primary btn-sm" onclick="openDiscover()">Add a Job</button>` : ''}</div>`;
    return;
  }

  container.innerHTML = filtered.map(j => {
    const p = j.parsed || {};
    const best = (j.ranking || []).find(r => r.id === j.selectedProfileId) || j.ranking?.[0] || {};
    const score = best.score ?? 0;
    const recommendation = best.recommendation || (score >= 60 && best.isEligible !== false ? 'Apply' : 'Do not apply');
    const isSent = j.status === 'Email sent' || Boolean(j.sentAt);
    const valScore = j.jobValidationScore ?? j.qualityScore;
    const valStatus = valScore === undefined ? 'Not checked' : valScore >= 70 ? 'Valid' : valScore >= 45 ? 'Review' : 'Low quality';
    const valBadge = valScore >= 70 ? 'badge-success' : valScore >= 45 ? 'badge-warning' : 'badge-neutral';
    const jobLink = j.linkedinUrl || j.sourceUrl || p.url || '';

    const reqMatched = (best.breakdown?.requiredSkills?.matched || []).map(s => `<span class="skill-pill matched">${escapeHtml(s)}</span>`).join('');
    const reqMissing = (best.breakdown?.requiredSkills?.missing || []).map(s => `<span class="skill-pill missing">${escapeHtml(s)}</span>`).join('');
    const skillsList = (reqMatched || reqMissing)
      ? `${reqMatched}${reqMissing}`
      : (p.skills || []).map(s => `<span class="skill-pill">${escapeHtml(s)}</span>`).join('');

    const noticeHtml = j.status === 'Schedule failed' && j.failureReason
      ? `<div class="inline-notice danger"><span>Scheduled send failed: ${escapeHtml(j.failureReason)}</span><button type="button" class="btn btn-primary btn-sm" onclick="openEmailModal('${escapeHtml(j.id)}')">Retry</button></div>`
      : j.status === 'Ambiguous'
      ? `<div class="inline-notice warning"><span>Delivery status needs confirmation in Gmail Sent folder.</span><div class="card-actions"><button type="button" class="btn btn-primary btn-sm" onclick="reconcileJob('${escapeHtml(j.id)}', 'confirm_delivered')">Confirm Sent</button><button type="button" class="btn btn-secondary btn-sm" onclick="reconcileJob('${escapeHtml(j.id)}', 'retry_schedule')">Reschedule</button></div></div>`
      : '';

    return `
      <article class="job-card" data-job-id="${escapeHtml(j.id)}">
        <div class="job-card-head">
          <div>
            <h3 class="job-title">${escapeHtml(p.title || 'Untitled Position')}</h3>
            <div class="job-company-line">${escapeHtml(p.company || 'Company not specified')}</div>
          </div>
          <div class="job-match-summary">
            <span class="badge ${valBadge}">${escapeHtml(valStatus)}</span>
            <span class="badge ${recommendation === 'Apply' ? 'badge-success' : 'badge-neutral'}">${escapeHtml(recommendation)}</span>
            <span class="badge badge-accent">${score}% match</span>
          </div>
        </div>

        <div class="job-meta-grid">
          <div class="meta-item"><div class="meta-label">Location</div><div class="meta-value">${escapeHtml(p.location || 'Not specified')}</div></div>
          <div class="meta-item"><div class="meta-label">Experience</div><div class="meta-value">${escapeHtml(p.experience || 'Not stated')}</div></div>
          <div class="meta-item"><div class="meta-label">Work Mode</div><div class="meta-value">${escapeHtml(workModeFor(j))}</div></div>
          <div class="meta-item"><div class="meta-label">Best CV</div><div class="meta-value">${escapeHtml(best.name || profileNameById(j.selectedProfileId))}</div></div>
        </div>

        ${noticeHtml}

        <details class="job-details-drawer">
          <summary>View match details &amp; skill breakdown</summary>
          <div class="job-details-body">
            ${best.why ? `<div><strong>Summary:</strong> ${escapeHtml(best.why)}</div>` : ''}
            ${best.gaps ? `<div><strong>Skill gaps:</strong> ${escapeHtml(best.gaps)}</div>` : ''}
            ${skillsList ? `<div><strong>Skills</strong><div class="pill-group">${skillsList}</div></div>` : ''}
            ${(best.unmetRequirements || []).length ? `<div><strong>Unmet requirements:</strong> ${escapeHtml(best.unmetRequirements.join(' · '))}</div>` : ''}
            ${(j.validationWarnings || []).length ? `<div><strong>Posting warnings:</strong> ${escapeHtml(j.validationWarnings.join(' · '))}</div>` : ''}
          </div>
        </details>

        <div class="job-footer">
          <div class="job-match-summary">
            <span class="badge ${stageBadgeClass(mapPipelineDisplayStage(j) || j.status)}">${escapeHtml(j.status || 'Needs review')}</span>
            ${j.scheduledAt ? `<span class="helper-text" style="margin:0;">Scheduled ${escapeHtml(toISTDisplay(j.scheduledAt))}</span>` : ''}
            ${j.sentAt ? `<span class="helper-text" style="margin:0;">Sent ${escapeHtml(formatDateShort(j.sentAt))}</span>` : ''}
          </div>

          <div class="job-actions">
            <button type="button" class="btn btn-primary btn-sm" onclick="openEmailModal('${escapeHtml(j.id)}')">${j.status === 'Scheduled' ? 'Edit Schedule' : 'Prepare Email'}</button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="openPipelineModal('${escapeHtml(j.id)}')">Track</button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="openEditModal('${escapeHtml(j.id)}')">Edit</button>
            ${j.status !== 'Saved' && !isSent ? `<button type="button" class="btn btn-secondary btn-sm" onclick="updateJobStatus('${escapeHtml(j.id)}', 'Saved')">Save</button>` : ''}
            ${jobLink ? `<a href="${escapeHtml(jobLink)}" target="_blank" rel="noreferrer" class="btn btn-secondary btn-sm">Source ↗</a>` : ''}
            ${!isSent ? `<button type="button" class="btn btn-danger btn-sm" onclick="deleteJob('${escapeHtml(j.id)}')">Delete</button>` : `<span class="badge badge-neutral">Locked</span>`}
          </div>
        </div>
      </article>`;
  }).join('');
}

$('jobSearch')?.addEventListener('input', renderJobFeed);
$('recFilter')?.addEventListener('change', renderJobFeed);
$('statusFilter')?.addEventListener('change', renderJobFeed);
$('sortFilter')?.addEventListener('change', renderJobFeed);

// ── 3. Applications (Unified Pipeline) ──
$('stageFilterRow')?.addEventListener('click', event => {
  const chip = event.target.closest('[data-stage-filter]');
  if (!chip) return;
  activeStageFilter = chip.dataset.stageFilter;
  document.querySelectorAll('#stageFilterRow .chip').forEach(c => c.classList.toggle('active', c === chip));
  renderApplicationsView();
});

function renderApplicationsView() {
  const container = $('applicationsTableContainer');
  if (!container) return;

  const tracked = jobs.filter(j => {
    const stage = mapPipelineDisplayStage(j);
    if (!stage) return false;
    return activeStageFilter === 'all' || stage === activeStageFilter;
  });

  if (!tracked.length) {
    container.innerHTML = `<div class="empty-state"><span>No applications in this stage.</span></div>`;
    return;
  }

  container.innerHTML = `
    <table class="apps-table">
      <thead>
        <tr>
          <th>Company</th>
          <th>Position</th>
          <th>Application Date</th>
          <th>Selected CV</th>
          <th>Status</th>
          <th>Next Follow-up</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        ${tracked.map(j => {
          const p = j.parsed || {};
          const stage = mapPipelineDisplayStage(j) || 'Saved';
          const isSent = j.status === 'Email sent' || Boolean(j.sentAt);
          const appDate = j.pipeline?.appliedAt || j.sentAt || j.scheduledAt || j.createdAt;
          return `
            <tr>
              <td data-label="Company"><strong>${escapeHtml(p.company || 'Not specified')}</strong></td>
              <td data-label="Position">${escapeHtml(p.title || 'Untitled Position')}</td>
              <td data-label="Date">${escapeHtml(formatDateShort(appDate))}</td>
              <td data-label="Selected CV">${escapeHtml(profileNameById(j.selectedProfileId))}</td>
              <td data-label="Status"><span class="badge ${stageBadgeClass(stage)}">${escapeHtml(stage)}</span></td>
              <td data-label="Follow-up">${escapeHtml(j.pipeline?.followUpAt || '—')}</td>
              <td data-label="Actions">
                <div class="card-actions">
                  <button type="button" class="btn btn-secondary btn-sm" onclick="openPipelineModal('${escapeHtml(j.id)}')">Update</button>
                  ${!isSent ? `<button type="button" class="btn btn-secondary btn-sm" onclick="openEmailModal('${escapeHtml(j.id)}')">Email</button>` : `<span class="badge badge-neutral">Protected</span>`}
                </div>
              </td>
            </tr>`;
        }).join('')}
      </tbody>
    </table>`;
}

// Pipeline Tracking Modal
window.openPipelineModal = id => {
  const j = jobs.find(x => x.id === id);
  if (!j) return;
  const p = j.pipeline || {};
  $('pmJobId').value = j.id;
  $('pmRevision').value = p.revision || 0;
  $('pipelineModalSubtitle').textContent = `${j.parsed?.title || 'Position'} · ${j.parsed?.company || 'Company'}`;

  const allowed = j.pipelineAllowedStages || ['Discovered', 'Shortlisted', 'Ready to Apply', 'Applied', 'Follow-up Due', 'Interview', 'Offer', 'Rejected', 'Withdrawn'];
  $('pmStage').innerHTML = allowed.map(s => `<option value="${escapeHtml(s)}" ${s === p.stage ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('');
  $('pmAppliedAt').value = p.appliedAt || '';
  $('pmFollowUpAt').value = p.followUpAt || '';
  $('pmRecruiterName').value = p.recruiterName || '';
  $('pmRecruiterEmail').value = p.recruiterEmail || j.recipient || j.parsed?.email || '';
  $('pmNotes').value = p.notes || '';
  $('pmError').classList.add('hidden');

  const timeline = (p.timeline || []).slice().reverse().slice(0, 6);
  $('pmTimelineContainer').innerHTML = timeline.length
    ? `<strong>Recent Updates</strong><ol>${timeline.map(e => `<li>${escapeHtml(formatDateShort(e.at))} — ${escapeHtml(e.type === 'stage_changed' ? `${e.from} → ${e.to}` : 'Details updated')}</li>`).join('')}</ol>`
    : '';

  activateDialog('pipelineModal', '#pmStage');
};

function closePipelineModal() { deactivateDialog('pipelineModal'); }
$('closePipelineModal')?.addEventListener('click', closePipelineModal);
$('cancelPipelineModal')?.addEventListener('click', closePipelineModal);

$('pipelineModalForm')?.addEventListener('submit', async event => {
  event.preventDefault();
  const id = $('pmJobId').value;
  const btn = $('savePipelineModalBtn');
  const errBox = $('pmError');
  errBox.classList.add('hidden');

  const payload = {
    stage: $('pmStage').value,
    revision: Number($('pmRevision').value || 0),
    recruiterName: $('pmRecruiterName').value.trim(),
    recruiterEmail: $('pmRecruiterEmail').value.trim(),
    notes: $('pmNotes').value.trim()
  };
  if ($('pmAppliedAt').value) payload.appliedAt = $('pmAppliedAt').value;
  if ($('pmFollowUpAt').value) payload.followUpAt = $('pmFollowUpAt').value;

  btn.disabled = true;
  try {
    await api(`/api/jobs/${encodeURIComponent(id)}/pipeline`, { method: 'PATCH', body: JSON.stringify(payload) });
    closePipelineModal();
    showToast('Application progress saved.', 'success');
    await refresh();
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
});

// ── 4. Scheduled Emails ──
function renderScheduledQueue() {
  const container = $('scheduledList');
  if (!container) return;
  if (!scheduledJobs.length) {
    container.innerHTML = `<div class="empty-state"><span>No scheduled emails in the queue.</span><button type="button" class="btn btn-secondary btn-sm" onclick="switchTab('feed')">Browse Jobs</button></div>`;
    return;
  }

  container.innerHTML = scheduledJobs.map(s => {
    const p = s.parsed || {};
    const scheduledDate = new Date(s.scheduledAt);
    const timeIST = s.scheduledAtIST || toISTDisplay(s.scheduledAt);
    const countdown = getCountdownString(scheduledDate);
    return `
      <div class="list-row">
        <div class="list-row-info">
          <div class="list-row-title">${escapeHtml(p.title || 'Application')} · ${escapeHtml(p.company || 'Company')}</div>
          <div class="list-row-meta">To: ${escapeHtml(s.recipient || 'Recruiter')} · CV: ${escapeHtml(s.selectedResumeFile || 'Resume PDF')} · ${escapeHtml(timeIST)} IST</div>
          ${s.status === 'Schedule failed' && s.failureReason ? `<div class="inline-notice danger" style="margin-top:6px;">${escapeHtml(s.failureReason)}</div>` : ''}
        </div>
        <div class="list-row-right">
          <span class="badge ${s.status === 'Schedule failed' ? 'badge-danger' : 'badge-accent'}">${escapeHtml(s.status === 'Schedule failed' ? 'Failed' : countdown)}</span>
          <button type="button" class="btn btn-secondary btn-sm" onclick="openEmailModal('${escapeHtml(s.id)}')">Edit</button>
          <button type="button" class="btn btn-danger btn-sm" onclick="cancelSchedule('${escapeHtml(s.id)}')">Cancel</button>
        </div>
      </div>`;
  }).join('');
}

// ── 5. CV Profiles ──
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
  el.style.color = isError ? 'var(--rose)' : 'var(--emerald)';
}

function renderProfiles() {
  const container = $('profilesListContainer');
  if (!container) return;
  if (!profilesList.length) {
    container.innerHTML = `<div class="empty-state"><span>No CV profiles available. Upload a PDF above to create one.</span></div>`;
    return;
  }

  container.innerHTML = profilesList.map(p => {
    const prev = Array.isArray(p.previousVersions) ? p.previousVersions : [];
    const historyHtml = prev.length ? `
      <details class="profile-history">
        <summary>Previous versions (${prev.length})</summary>
        <ul>
          ${prev.map(v => `
            <li>
              <span>${escapeHtml(v.displayName || v.resumeFile)}</span>
              ${v.uploadedAt ? ` · ${escapeHtml(formatDateShort(v.uploadedAt))}` : ''}
              ${v.fileAvailable ? `
                <a href="/api/profiles/${encodeURIComponent(p.id)}/pdf?version=${encodeURIComponent(v.resumeFile)}" target="_blank" rel="noopener">View</a>
                <a href="/api/profiles/${encodeURIComponent(p.id)}/pdf?version=${encodeURIComponent(v.resumeFile)}&download=1">Download</a>
              ` : ' (unavailable)'}
            </li>`).join('')}
        </ul>
      </details>` : '';

    return `
      <article class="profile-card" data-profile-id="${escapeHtml(p.id)}">
        <div class="profile-card-head">
          <div class="profile-card-name">${escapeHtml(p.name)}</div>
          <span class="badge ${p.isCustom ? 'badge-accent' : 'badge-neutral'}">${p.isCustom ? 'Custom' : 'Built-in'}</span>
        </div>
        <div class="profile-meta-list">
          <div>File: <code>${escapeHtml(p.displayName || 'Not uploaded')}</code></div>
          <div>Size: ${escapeHtml(formatFileSize(p.sizeBytes))} · Updated: ${escapeHtml(formatDateShort(p.updatedAt))}</div>
        </div>
        <div class="card-actions">
          ${p.fileAvailable ? `
            <a class="btn btn-secondary btn-sm" href="/api/profiles/${encodeURIComponent(p.id)}/pdf" target="_blank" rel="noopener">View CV</a>
            <a class="btn btn-secondary btn-sm" href="/api/profiles/${encodeURIComponent(p.id)}/pdf?download=1">Download</a>
          ` : ''}
          <label class="btn btn-secondary btn-sm profile-replace-label">
            Replace PDF
            <input type="file" accept=".pdf,application/pdf" class="hidden-file-input" onchange="window.replaceProfilePdf('${escapeHtml(p.id)}', this)">
          </label>
          ${p.isCustom ? `<button type="button" class="btn btn-danger btn-sm" onclick="window.deleteCustomProfile('${escapeHtml(p.id)}', '${escapeHtml(p.name)}')">Delete</button>` : ''}
        </div>
        ${historyHtml}
      </article>`;
  }).join('');
}

$('createProfileForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('newProfileName')?.value.trim();
  const file = $('newProfilePdf')?.files?.[0];
  if (!name || name.length < 2) { setProfileUploadStatus('Enter a profile name (at least 2 characters).', true); return; }
  if (!file || !file.name.toLowerCase().endsWith('.pdf')) { setProfileUploadStatus('Choose a valid .pdf file.', true); return; }
  if (file.size > 10 * 1024 * 1024) { setProfileUploadStatus('PDF exceeds the 10 MB limit.', true); return; }

  const btn = $('createProfileBtn');
  btn.disabled = true;
  setProfileUploadStatus('Uploading PDF…');
  try {
    const dataBase64 = await readFileAsBase64(file);
    await api('/api/profiles', { method: 'POST', body: JSON.stringify({ name, fileName: file.name, mimeType: file.type || 'application/pdf', dataBase64 }) });
    e.target.reset();
    await refresh();
    setProfileUploadStatus(`Created "${name}".`);
    showToast(`CV profile "${name}" created.`, 'success');
  } catch (err) {
    setProfileUploadStatus(err.message || 'Upload failed.', true);
    showToast(err.message || 'Upload failed.', 'error');
  } finally {
    btn.disabled = false;
  }
});

window.replaceProfilePdf = async (profileId, input) => {
  const file = input?.files?.[0];
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.pdf')) { setProfileUploadStatus('Only .pdf files are allowed.', true); input.value = ''; return; }
  if (file.size > 10 * 1024 * 1024) { setProfileUploadStatus('PDF exceeds the 10 MB limit.', true); input.value = ''; return; }

  setProfileUploadStatus('Replacing PDF…');
  try {
    const dataBase64 = await readFileAsBase64(file);
    await api(`/api/profiles/${encodeURIComponent(profileId)}/pdf`, { method: 'POST', body: JSON.stringify({ fileName: file.name, mimeType: file.type || 'application/pdf', dataBase64 }) });
    await refresh();
    setProfileUploadStatus('PDF updated. Previous version preserved.');
    showToast('CV PDF replaced.', 'success');
  } catch (err) {
    setProfileUploadStatus(err.message || 'Replacement failed.', true);
    showToast(err.message || 'Replacement failed.', 'error');
  } finally {
    input.value = '';
  }
};

window.deleteCustomProfile = async (profileId, name) => {
  const confirmed = await showConfirmDialog({
    title: `Delete "${name}"?`,
    message: 'Remove this custom CV profile from active matching?',
    detail: 'Profiles used by sent or scheduled applications cannot be deleted.',
    confirmText: 'Delete Profile',
    isDanger: true
  });
  if (!confirmed) return;

  try {
    await api(`/api/profiles/${encodeURIComponent(profileId)}`, { method: 'DELETE' });
    await refresh();
    setProfileUploadStatus(`Deleted "${name}".`);
    showToast(`Deleted "${name}".`, 'success');
  } catch (err) {
    setProfileUploadStatus(err.message || 'Could not delete profile.', true);
    showToast(err.message, 'error');
  }
};

// ── 6. Settings ──
function renderSettingsView(health) {
  const gmail = $('setting-gmail-info');
  if (gmail) {
    gmail.textContent = health.gmailConfigured ? 'Connected' : 'Not configured';
    gmail.style.color = health.gmailConfigured ? 'var(--emerald)' : 'var(--rose)';
  }
  const tg = $('setting-telegram-info');
  if (tg) {
    tg.textContent = health.telegramConfigured ? 'Connected' : 'Manual mode';
    tg.style.color = health.telegramConfigured ? 'var(--emerald)' : 'var(--text-secondary)';
  }
  const db = $('setting-db-info');
  if (db) {
    db.textContent = health.mongoConnected ? 'Cloud storage connected' : 'Local storage active';
    db.style.color = health.mongoConnected ? 'var(--emerald)' : 'var(--text-secondary)';
  }
}

function renderSettingsError() {
  ['setting-gmail-info', 'setting-telegram-info', 'setting-db-info'].forEach(id => {
    const el = $(id);
    if (el) { el.textContent = 'Unavailable — retry'; el.style.color = 'var(--amber)'; }
  });
}

// ── 7. Discover Jobs (Extraction & Validation) ──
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
  if (!text && !url) { status.textContent = 'Paste a job description to preview extracted fields.'; preview.classList.add('hidden'); return; }
  status.textContent = url ? 'Reading page and extracting details…' : 'Extracting details…';
  const source = await jobSourceFor(url);
  if (version !== extractionVersion) return;
  try {
    const result = await api('/api/extract-job', { method: 'POST', body: JSON.stringify({ text, sourceText: source.text || '' }) });
    if (version !== extractionVersion) return;
    const p = result.parsed || {};
    const d = p.details || {};
    const rows = [
      ['Job Title', p.title], ['Company', p.company], ['Location', p.location], ['Work Mode', d.workMode],
      ['Experience', p.experience], ['Contact Email', p.email], ['Required Skills', p.requiredSkills], ['Preferred Skills', p.preferredSkills]
    ];
    preview.innerHTML = rows.map(([label, val]) => `<div class="detail-item"><span class="detail-label">${escapeHtml(label)}</span><span class="detail-value">${escapeHtml(Array.isArray(val) ? val.join(', ') || 'Not specified' : val || 'Not specified')}</span></div>`).join('');
    preview.classList.remove('hidden');
    status.textContent = 'Preview ready.';
  } catch (err) {
    if (version === extractionVersion) status.textContent = `Could not preview details: ${err.message}`;
  }
}

for (const id of ['jobText', 'sourceUrl']) {
  $(id)?.addEventListener('input', () => {
    ++extractionVersion;
    clearTimeout(extractionTimer);
    extractionTimer = setTimeout(previewJobExtraction, 500);
  });
}

// ── 7b. Source URL Extraction & Editable Preview (JF-133) ──
let isExtractingUrl = false;
let currentUrlExtractionMeta = null;

function setUrlExtractBanner(type, message) {
  const el = $('urlExtractStatus');
  if (!el) return;
  el.className = `inline-notice ${type}`;
  el.textContent = message;
  el.classList.remove('hidden');
}

function formatPlatformLabel(platform) {
  const map = {
    linkedin_job: 'LinkedIn Job',
    linkedin_post: 'LinkedIn Post',
    linkedin_other: 'LinkedIn',
    naukri: 'Naukri',
    indeed: 'Indeed',
    greenhouse: 'Greenhouse',
    lever: 'Lever',
    ashby: 'Ashby',
    generic_web: 'Web Page'
  };
  return map[platform] || 'Source URL';
}

function populateUrlPreview(result) {
  const p = result?.parsed || {};
  currentUrlExtractionMeta = {
    originalSourceUrl: result.originalSourceUrl || $('sourceUrl').value.trim(),
    canonicalUrl: result.canonicalUrl || '',
    sourcePlatform: result.platform || '',
    extractedAt: result.extractedAt || new Date().toISOString()
  };
  $('urlPreviewPlatformBadge').textContent = formatPlatformLabel(result.platform);
  $('prevTitle').value = p.title || '';
  $('prevCompany').value = p.company || '';
  $('prevLocation').value = p.location || '';
  $('prevWorkMode').value = p.workMode || '';
  $('prevExperience').value = p.experience || '';
  $('prevEmail').value = p.email || '';
  $('prevReqSkills').value = Array.isArray(p.requiredSkills) ? p.requiredSkills.join(', ') : '';
  $('prevPrefSkills').value = Array.isArray(p.preferredSkills) ? p.preferredSkills.join(', ') : '';
  $('prevResponsibilities').value = Array.isArray(p.responsibilities) ? p.responsibilities.join('\n') : (p.responsibilities || '');
  $('prevDescription').value = p.description || '';
  $('prevSourceMeta').textContent = `Original URL preserved: ${currentUrlExtractionMeta.originalSourceUrl} · Extracted: ${toISTDisplay(currentUrlExtractionMeta.extractedAt)}`;

  const warnings = Array.isArray(result.warnings) ? result.warnings : [];
  const wBox = $('urlPreviewWarnings');
  wBox.classList.toggle('hidden', !warnings.length);
  wBox.innerHTML = warnings.map(w => `<div>${escapeHtml(w)}</div>`).join('');
  $('urlPreviewCard').classList.remove('hidden');
}

$('extractUrlBtn')?.addEventListener('click', async () => {
  if (isExtractingUrl) return;
  const errBox = $('quickError');
  errBox.classList.add('hidden');
  const url = $('sourceUrl').value.trim();
  if (!url) {
    setUrlExtractBanner('warning', 'Enter a job source URL first, or paste the job description manually below.');
    $('sourceUrl').focus();
    return;
  }

  const btn = $('extractUrlBtn');
  isExtractingUrl = true;
  btn.disabled = true;
  btn.textContent = 'Extracting…';
  setUrlExtractBanner('warning', 'Fetching source page and extracting job details…');
  $('urlPreviewCard').classList.add('hidden');

  try {
    const result = await api('/api/extract-url', {
      method: 'POST',
      body: JSON.stringify({ url })
    });
    if (!result || typeof result !== 'object') {
      throw new Error('Received an invalid extraction response.');
    }
    if (!result.ok || result.status === 'blocked' || result.status === 'timeout' || result.status === 'error') {
      currentUrlExtractionMeta = {
        originalSourceUrl: result.originalSourceUrl || url,
        canonicalUrl: result.canonicalUrl || '',
        sourcePlatform: result.platform || '',
        extractedAt: result.extractedAt || new Date().toISOString()
      };
      const msg = (result.warnings && result.warnings[0]) || result.error || 'Could not extract job details from this URL. Please paste the description manually below.';
      setUrlExtractBanner('danger', msg);
      $('jobText').focus();
      return;
    }
    populateUrlPreview(result);
    if (result.status === 'partial') {
      setUrlExtractBanner('warning', 'Partial details extracted. Please review missing fields in the preview below before saving.');
    } else {
      setUrlExtractBanner('success', 'Job details extracted. Review the editable preview below and click Confirm & Save Job.');
    }
  } catch (err) {
    setUrlExtractBanner('danger', err.message || 'Could not extract job details. Please paste the job description manually below.');
    $('jobText').focus();
  } finally {
    isExtractingUrl = false;
    btn.disabled = false;
    btn.textContent = 'Extract from URL';
  }
});

$('closeUrlPreviewBtn')?.addEventListener('click', () => $('urlPreviewCard').classList.add('hidden'));
$('discardUrlPreviewBtn')?.addEventListener('click', () => {
  $('urlPreviewCard').classList.add('hidden');
  currentUrlExtractionMeta = null;
});

$('saveUrlPreviewBtn')?.addEventListener('click', async () => {
  const errBox = $('quickError');
  errBox.classList.add('hidden');
  const title = $('prevTitle').value.trim();
  const company = $('prevCompany').value.trim();
  const location = $('prevLocation').value.trim();
  const workMode = $('prevWorkMode').value.trim();
  const experience = $('prevExperience').value.trim();
  const email = $('prevEmail').value.trim();
  const reqSkills = $('prevReqSkills').value.trim();
  const prefSkills = $('prevPrefSkills').value.trim();
  const responsibilities = $('prevResponsibilities').value.trim();
  const description = $('prevDescription').value.trim();
  const sourceUrl = currentUrlExtractionMeta?.originalSourceUrl || $('sourceUrl').value.trim();

  const composed = [
    title && `Job Title: ${title}`,
    company && `Company: ${company}`,
    location && `Location: ${location}`,
    workMode && `Work Mode: ${workMode}`,
    experience && `Experience: ${experience}`,
    email && `Contact: ${email}`,
    reqSkills && `Required Skills: ${reqSkills}`,
    prefSkills && `Preferred Skills: ${prefSkills}`,
    responsibilities && `Responsibilities:\n${responsibilities}`,
    description && `Job Description:\n${description}`
  ].filter(Boolean).join('\n');

  if (composed.length < 15) {
    errBox.textContent = 'Complete at least the job title and description before saving.';
    errBox.classList.remove('hidden');
    return;
  }

  const btn = $('saveUrlPreviewBtn');
  btn.disabled = true;
  btn.textContent = 'Saving…';
  try {
    const job = await api('/api/analyze', {
      method: 'POST',
      body: JSON.stringify({
        text: composed,
        source: 'url',
        sourceUrl,
        sourcePlatform: currentUrlExtractionMeta?.sourcePlatform || '',
        extractedAt: currentUrlExtractionMeta?.extractedAt || new Date().toISOString()
      })
    });
    $('urlPreviewCard').classList.add('hidden');
    $('sourceUrl').value = '';
    $('jobText').value = '';
    $('urlExtractStatus').classList.add('hidden');
    currentUrlExtractionMeta = null;
    await refresh();
    showToast(job.duplicate ? 'Exact duplicate detected — existing job opened.' : 'Job saved and added to your pipeline.', job.duplicate ? 'warning' : 'success');
    openEmailModal(job.id);
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Confirm & Save Job';
  }
});

$('validateBtn')?.addEventListener('click', async () => {
  const errBox = $('quickError');
  errBox.classList.add('hidden');
  const text = $('jobText').value.trim();
  if (!text || text.length < 15) {
    errBox.textContent = 'Paste a complete job description before validating.';
    errBox.classList.remove('hidden');
    return;
  }
  const btn = $('validateBtn');
  btn.disabled = true;
  btn.textContent = 'Validating…';
  try {
    const source = await jobSourceFor($('sourceUrl').value.trim());
    const res = await api('/api/validate', { method: 'POST', body: JSON.stringify({ text, sourceUrl: $('sourceUrl').value.trim(), sourceText: source.text || '' }) });
    currentValidationResult = { text, sourceUrl: $('sourceUrl').value.trim(), sourceText: source.text || '', ...res };
    renderValidationPreview(res);
  } catch (err) {
    $('validationPreview').classList.add('hidden');
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Validate & Review';
  }
});

function renderValidationPreview(val) {
  const p = val.parsed || {};
  $('validationPreview').classList.remove('hidden');
  $('valParamTitle').textContent = p.title || 'Not detected';
  $('valParamCompany').textContent = p.company || 'Not detected';
  $('valParamExp').textContent = p.experience || 'Not stated';
  $('valParamContact').textContent = p.email || (p.url ? 'Link only' : 'Not found');
  $('valParamLoc').textContent = p.location || 'Not stated';
  const top = val.ranking?.[0];
  $('valParamLevel').textContent = top?.seniorityLevel || 'Mid-level';
  $('valParamEligibility').textContent = top?.isEligible === false ? 'Not eligible' : 'Eligible';
  $('valParamMatch').textContent = top ? `${top.name} (${top.score}%)` : '—';
  $('validationQualityBadge').textContent = `Quality: ${val.checks?.qualityScore || 0}%`;

  const reqSkills = (p.requiredSkills || []).map(s => `<span class="skill-pill matched">${escapeHtml(s)}</span>`).join('');
  const prefSkills = (p.preferredSkills || []).map(s => `<span class="skill-pill">${escapeHtml(s)}</span>`).join('');
  $('valSkillsContainer').innerHTML = (reqSkills || prefSkills) ? `${reqSkills}${prefSkills}` : '';

  const warnings = val.warnings || [];
  $('valSuccessBanner').classList.toggle('hidden', warnings.length > 0);
  const wBox = $('valWarningsList');
  wBox.classList.toggle('hidden', !warnings.length);
  wBox.innerHTML = warnings.map(w => `<div>${escapeHtml(w)}</div>`).join('');
}

$('closeValidationBtn')?.addEventListener('click', () => $('validationPreview').classList.add('hidden'));
$('discardValidationBtn')?.addEventListener('click', () => {
  $('validationPreview').classList.add('hidden');
  $('extractionPreview').classList.add('hidden');
  $('jobText').value = '';
  $('sourceUrl').value = '';
});

$('approveValidationBtn')?.addEventListener('click', async () => {
  if (!currentValidationResult) return;
  const btn = $('approveValidationBtn');
  btn.disabled = true;
  try {
    const job = await api('/api/analyze', { method: 'POST', body: JSON.stringify({ text: currentValidationResult.text, sourceUrl: currentValidationResult.sourceUrl, sourceText: currentValidationResult.sourceText }) });
    $('validationPreview').classList.add('hidden');
    $('extractionPreview').classList.add('hidden');
    $('jobText').value = '';
    $('sourceUrl').value = '';
    await refresh();
    showToast('Job added to your workspace.', 'success');
    openEmailModal(job.id);
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

$('analyzeBtn')?.addEventListener('click', async () => {
  const errBox = $('quickError');
  errBox.classList.add('hidden');
  const text = $('jobText').value.trim();
  if (text.length < 10) { errBox.textContent = 'Paste a job description first.'; errBox.classList.remove('hidden'); return; }
  const btn = $('analyzeBtn');
  btn.disabled = true;
  btn.textContent = 'Saving…';
  try {
    const source = await jobSourceFor($('sourceUrl').value.trim());
    const job = await api('/api/analyze', { method: 'POST', body: JSON.stringify({ text, sourceUrl: $('sourceUrl').value.trim(), sourceText: source.text || '' }) });
    $('jobText').value = '';
    $('sourceUrl').value = '';
    $('extractionPreview').classList.add('hidden');
    await refresh();
    showToast(job.duplicate ? 'This job already exists in your workspace.' : 'Job saved and ranked.', job.duplicate ? 'warning' : 'success');
    openEmailModal(job.id);
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save & Prepare Email';
  }
});

// ── 8. Email Modal & Scheduling ──
let draftGeneration = 0;
let draftProfileId = '';
let draftBaseline = '';
let draftHasSavedContent = false;
function draftContents() { return JSON.stringify(['emailSubject', 'emailBody'].map(id => $(id).value)); }

window.openEmailModal = async id => {
  const j = jobs.find(x => x.id === id);
  if (!j) return;
  currentJobId = id;
  const p = j.parsed || {};
  $('modalJobSubtitle').textContent = `${p.title || 'Position'} · ${p.company || 'Company'}`;
  $('profileSelect').innerHTML = profilesList.map(pr => `<option value="${escapeHtml(pr.id)}" ${pr.id === j.selectedProfileId ? 'selected' : ''}>${escapeHtml(pr.name)}${pr.id === j.recommendedProfileId ? ' (Recommended)' : ''}</option>`).join('');
  $('toEmail').value = j.recipient || p.email || '';
  $('emailSubject').value = j.emailDraft?.subject || '';
  $('emailBody').value = j.emailDraft?.body || '';
  draftProfileId = $('profileSelect').value;
  draftBaseline = draftContents();
  draftHasSavedContent = Boolean(j.emailDraft?.subject || j.emailDraft?.body);
  setAttachmentLabel();
  $('modalError').classList.add('hidden');

  if (j.status === 'Scheduled' && j.scheduledAt) {
    setSendMode('schedule');
    $('scheduleDateTime').value = formatDateTimeLocal(new Date(j.scheduledAt));
  } else {
    setSendMode('now');
    $('scheduleDateTime').value = formatDateTimeLocal(getTomorrowMorning());
  }
  activateDialog('modal', '#toEmail');
  if (!j.emailDraft?.subject && !j.emailDraft?.body) await generateDraft(id, $('profileSelect').value);
};

function setAttachmentLabel() {
  const match = profilesList.find(p => p.id === $('profileSelect').value);
  $('attachmentName').textContent = match?.displayName || 'Resume PDF';
}

async function generateDraft(jobId, targetId) {
  const generation = ++draftGeneration;
  const fields = ['emailSubject', 'emailBody', 'actionBtn', 'saveDraftBtn'];
  fields.forEach(id => { $(id).disabled = true; });
  try {
    const res = await api(`/api/jobs/${encodeURIComponent(jobId)}/generate-email`, { method: 'POST', body: JSON.stringify({ profileId: targetId }) });
    if (generation !== draftGeneration || currentJobId !== jobId) return;
    $('emailSubject').value = res.subject || '';
    $('emailBody').value = res.body || '';
    draftProfileId = targetId;
    draftBaseline = draftContents();
    return true;
  } catch (err) {
    if (generation === draftGeneration) showToast(`Could not generate draft: ${err.message}`, 'error');
    return false;
  } finally {
    if (generation === draftGeneration) fields.forEach(id => { $(id).disabled = false; });
  }
}

$('profileSelect')?.addEventListener('change', async () => {
  const selected = $('profileSelect').value;
  if ((draftHasSavedContent || draftContents() !== draftBaseline)) {
    const ok = await showConfirmDialog({ title: 'Replace draft?', message: 'Generate a new draft using the selected CV profile?', confirmText: 'Replace', isDanger: false });
    if (!ok) { $('profileSelect').value = draftProfileId; return; }
  }
  setAttachmentLabel();
  if (currentJobId && !(await generateDraft(currentJobId, selected))) { $('profileSelect').value = draftProfileId; setAttachmentLabel(); }
});

$('regenerateDraftBtn')?.addEventListener('click', async () => {
  if (!currentJobId) return;
  if ((draftHasSavedContent || draftContents() !== draftBaseline)) {
    const ok = await showConfirmDialog({ title: 'Regenerate draft?', message: 'Replace your current text with a freshly generated draft?', confirmText: 'Regenerate', isDanger: false });
    if (!ok) return;
  }
  await generateDraft(currentJobId, $('profileSelect').value);
});

$('saveDraftBtn')?.addEventListener('click', async () => {
  if (!currentJobId) return;
  $('saveDraftBtn').disabled = true;
  try {
    const saved = await api(`/api/jobs/${encodeURIComponent(currentJobId)}/email`, {
      method: 'POST',
      body: JSON.stringify({ profileId: $('profileSelect').value, to: $('toEmail').value.trim(), subject: $('emailSubject').value, body: $('emailBody').value })
    });
    const idx = jobs.findIndex(j => j.id === currentJobId);
    if (idx >= 0) jobs[idx] = { ...jobs[idx], ...saved };
    draftBaseline = draftContents();
    draftHasSavedContent = true;
    showToast('Draft saved.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    $('saveDraftBtn').disabled = false;
  }
});

function setSendMode(mode) {
  sendMode = mode;
  $('btn-mode-now').classList.toggle('active', mode === 'now');
  $('btn-mode-schedule').classList.toggle('active', mode === 'schedule');
  $('scheduleOptionsContainer').classList.toggle('hidden', mode === 'now');
  $('actionBtnText').textContent = mode === 'now' ? 'Send Email' : 'Schedule Email';
}
$('btn-mode-now')?.addEventListener('click', () => setSendMode('now'));
$('btn-mode-schedule')?.addEventListener('click', () => setSendMode('schedule'));

function getTomorrowMorning() { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 30, 0, 0); return d; }
function getTomorrowMidday() { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(14, 0, 0, 0); return d; }
function getInTwoHours() { const d = new Date(); d.setHours(d.getHours() + 2); return d; }
function formatDateTimeLocal(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
$('chip-tomorrow-morning')?.addEventListener('click', () => { $('scheduleDateTime').value = formatDateTimeLocal(getTomorrowMorning()); setSendMode('schedule'); });
$('chip-tomorrow-midday')?.addEventListener('click', () => { $('scheduleDateTime').value = formatDateTimeLocal(getTomorrowMidday()); setSendMode('schedule'); });
$('chip-in-two-hours')?.addEventListener('click', () => { $('scheduleDateTime').value = formatDateTimeLocal(getInTwoHours()); setSendMode('schedule'); });

async function submitEmailAction(confirmPossibleDuplicate = false) {
  const errBox = $('modalError');
  const to = $('toEmail').value.trim();
  const subject = $('emailSubject').value.trim();
  const body = $('emailBody').value;
  const profileId = $('profileSelect').value;

  if (sendMode === 'now') {
    $('actionBtnText').textContent = 'Sending…';
    await api(`/api/jobs/${currentJobId}/send`, {
      method: 'POST',
      body: JSON.stringify({ to, subject, body, profileId, confirmPossibleDuplicate })
    });
    closeModal();
    await refresh();
    showToast('Email accepted by mail server.', 'success');
  } else {
    const scheduledAt = new Date($('scheduleDateTime').value);
    if (isNaN(scheduledAt.getTime()) || scheduledAt <= new Date()) throw new Error('Choose a future date and time.');
    $('actionBtnText').textContent = 'Scheduling…';
    await api(`/api/jobs/${currentJobId}/schedule`, {
      method: 'POST',
      body: JSON.stringify({ to, subject, body, profileId, scheduledAt: scheduledAt.toISOString(), confirmPossibleDuplicate })
    });
    closeModal();
    await refresh();
    showToast('Email scheduled.', 'success');
  }
}

$('actionBtn')?.addEventListener('click', async () => {
  const errBox = $('modalError');
  errBox.classList.add('hidden');
  const to = $('toEmail').value.trim();

  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    errBox.textContent = 'Enter a valid recipient email address.';
    errBox.classList.remove('hidden');
    return;
  }

  $('actionBtn').disabled = true;
  try {
    await submitEmailAction(false);
  } catch (err) {
    if (err.status === 409 && err.data?.requiresConfirmation && err.data?.duplicateType === 'possible_duplicate') {
      const reasons = (err.data.reasons || []).join(' ');
      const proceed = await showConfirmDialog({
        title: 'Possible duplicate application',
        message: `${reasons || 'A similar application already exists.'} Do you still want to proceed?`,
        confirmText: sendMode === 'now' ? 'Send Anyway' : 'Schedule Anyway',
        isDanger: false
      });
      if (proceed) {
        try {
          await submitEmailAction(true);
          return;
        } catch (retryErr) {
          errBox.textContent = retryErr.message;
          errBox.classList.remove('hidden');
        }
      }
      return;
    }
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  } finally {
    $('actionBtn').disabled = false;
    setSendMode(sendMode);
  }
});

function closeModal() { deactivateDialog('modal'); }
$('closeModal')?.addEventListener('click', closeModal);
$('cancelSend')?.addEventListener('click', closeModal);

// ── 9. Edit, Status, Cancel, Delete, Reconcile ──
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
function closeEditModal() { deactivateDialog('editModal'); }
$('closeEditModal')?.addEventListener('click', closeEditModal);
$('cancelEdit')?.addEventListener('click', closeEditModal);

$('saveEditBtn')?.addEventListener('click', async () => {
  const id = $('editJobId').value;
  $('saveEditBtn').disabled = true;
  try {
    await api(`/api/jobs/${id}`, {
      method: 'PUT',
      body: JSON.stringify({
        title: $('editTitle').value.trim(),
        company: $('editCompany').value.trim(),
        location: $('editLocation').value.trim(),
        experience: $('editExperience').value.trim(),
        email: $('editEmail').value.trim(),
        url: $('editUrl').value.trim(),
        skills: $('editSkills').value.split(',').map(s => s.trim()).filter(Boolean)
      })
    });
    closeEditModal();
    await refresh();
    showToast('Job updated and match recalculated.', 'success');
  } catch (err) {
    $('editModalError').textContent = err.message;
    $('editModalError').classList.remove('hidden');
  } finally {
    $('saveEditBtn').disabled = false;
  }
});

window.updateJobStatus = async (id, status) => {
  try {
    await api(`/api/jobs/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) });
    await refresh();
    showToast(`Status updated to ${status}.`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
};

window.cancelSchedule = async id => {
  const j = jobs.find(x => x.id === id);
  const confirmed = await showConfirmDialog({
    title: 'Cancel scheduled email?',
    message: `Cancel dispatch for "${j?.parsed?.title || 'this application'}"?`,
    detail: 'The job will return to Saved so you can send it later.',
    confirmText: 'Cancel Schedule',
    isDanger: true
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

window.deleteJob = async id => {
  const j = jobs.find(x => x.id === id);
  if (j && (j.status === 'Email sent' || j.sentAt)) {
    showToast('Sent applications cannot be deleted.', 'warning');
    return;
  }
  const confirmed = await showConfirmDialog({
    title: `Delete "${j?.parsed?.title || 'this job'}"?`,
    message: 'This removes the job permanently from your workspace.',
    detail: j?.status === 'Scheduled' ? 'Its pending scheduled email will also be cancelled.' : '',
    confirmText: 'Delete Job',
    isDanger: true
  });
  if (!confirmed) return;
  try {
    await api(`/api/jobs/${id}`, { method: 'DELETE' });
    showToast('Job deleted.', 'success');
    await refresh();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

window.reconcileJob = async (id, action) => {
  try {
    const res = await api('/api/scheduler/reconcile', { method: 'POST', body: JSON.stringify({ jobId: id, action }) });
    showToast(res.message || 'Status updated.', 'success');
    await refresh();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

// ── JF-122: Reusable Server-Side Pagination, Filters & URL State Sync ──
const paginationState = {
  feed: { page: 1, limit: 10, search: '', recommendation: 'all', profile: 'all', location: '', experience: '', status: 'all', sort: 'latest' },
  applications: { page: 1, limit: 10, search: '', stage: 'all', sort: 'latest' },
  scheduled: { page: 1, limit: 10, search: '', sort: 'soonest' }
};

const paginationSeq = { feed: 0, applications: 0, scheduled: 0 };

function renderPaginationBar(containerId, meta, onNavigate) {
  const el = $(containerId);
  if (!el) return;
  if (!meta || meta.total === 0) {
    el.innerHTML = meta ? `<div class="pagination-left"><span>Showing 0–0 of 0</span></div>` : '';
    return;
  }

  el.innerHTML = `
    <div class="pagination-left">
      <span>Showing <strong>${meta.from}–${meta.to}</strong> of <strong>${meta.total}</strong></span>
      <label class="pagination-size">
        <span>Per page</span>
        <select data-limit-select>
          ${[10, 20, 50].map(n => `<option value="${n}" ${meta.limit === n ? 'selected' : ''}>${n}</option>`).join('')}
        </select>
      </label>
    </div>
    <div class="pagination-controls" role="navigation" aria-label="Pagination">
      <button type="button" class="btn btn-secondary btn-sm" data-page-btn="1" ${!meta.hasPrev ? 'disabled' : ''}>First</button>
      <button type="button" class="btn btn-secondary btn-sm" data-page-btn="${Math.max(1, meta.page - 1)}" ${!meta.hasPrev ? 'disabled' : ''}>Prev</button>
      <span class="pagination-page-indicator">Page ${meta.page} of ${meta.totalPages}</span>
      <button type="button" class="btn btn-secondary btn-sm" data-page-btn="${Math.min(meta.totalPages, meta.page + 1)}" ${!meta.hasNext ? 'disabled' : ''}>Next</button>
      <button type="button" class="btn btn-secondary btn-sm" data-page-btn="${meta.totalPages}" ${!meta.hasNext ? 'disabled' : ''}>Last</button>
    </div>
  `;

  el.querySelectorAll('[data-page-btn]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      onNavigate({ page: Number(btn.dataset.pageBtn) });
    });
  });
  el.querySelector('[data-limit-select]')?.addEventListener('change', e => {
    onNavigate({ page: 1, limit: Number(e.target.value) });
  });
}

function syncUrlFromState(tab) {
  const params = new URLSearchParams();
  params.set('tab', tab);
  const st = paginationState[tab];
  if (st) {
    Object.entries(st).forEach(([k, v]) => {
      if (v !== '' && v !== 'all' && !(k === 'page' && v === 1) && !(k === 'limit' && v === 10)) {
        params.set(k, String(v));
      }
    });
  }
  const nextUrl = `${window.location.pathname}?${params.toString()}`;
  if (window.location.search !== `?${params.toString()}`) {
    window.history.pushState({ tab, state: st ? { ...st } : null }, '', nextUrl);
  }
}

function readStateFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get('tab') || 'dashboard';
  const safeLimit = v => ([10, 20, 50].includes(Number(v)) ? Number(v) : 10);
  const safePage = v => (Number.parseInt(v, 10) >= 1 ? Number.parseInt(v, 10) : 1);

  if (tab === 'feed') {
    const s = paginationState.feed;
    s.page = safePage(params.get('page'));
    s.limit = safeLimit(params.get('limit'));
    s.search = params.get('search') || '';
    s.recommendation = params.get('recommendation') || 'all';
    s.profile = params.get('profile') || 'all';
    s.location = params.get('location') || '';
    s.experience = params.get('experience') || '';
    s.status = params.get('status') || 'all';
    s.sort = params.get('sort') || 'latest';
    if ($('jobSearch')) $('jobSearch').value = s.search;
    if ($('recFilter')) $('recFilter').value = s.recommendation;
    if ($('profileFilter')) $('profileFilter').value = s.profile;
    if ($('locationFilter')) $('locationFilter').value = s.location;
    if ($('experienceFilter')) $('experienceFilter').value = s.experience;
    if ($('statusFilter')) $('statusFilter').value = s.status;
    if ($('sortFilter')) $('sortFilter').value = s.sort;
  } else if (tab === 'applications') {
    const s = paginationState.applications;
    s.page = safePage(params.get('page'));
    s.limit = safeLimit(params.get('limit'));
    s.search = params.get('search') || '';
    s.stage = params.get('stage') || 'all';
    s.sort = params.get('sort') || 'latest';
    activeStageFilter = s.stage;
    if ($('appsSearch')) $('appsSearch').value = s.search;
    if ($('appsSort')) $('appsSort').value = s.sort;
    document.querySelectorAll('#stageFilterRow .chip').forEach(c => c.classList.toggle('active', c.dataset.stageFilter === s.stage));
  } else if (tab === 'scheduled') {
    const s = paginationState.scheduled;
    s.page = safePage(params.get('page'));
    s.limit = safeLimit(params.get('limit'));
    s.search = params.get('search') || '';
    s.sort = params.get('sort') || 'soonest';
    if ($('scheduledSearch')) $('scheduledSearch').value = s.search;
    if ($('scheduledSort')) $('scheduledSort').value = s.sort;
  }
  return tab;
}

function populateProfileFilterOptions() {
  const select = $('profileFilter');
  if (!select) return;
  const current = paginationState.feed.profile || 'all';
  select.innerHTML = `<option value="all">All Profiles</option>` +
    profilesList.map(p => `<option value="${escapeHtml(p.id)}" ${p.id === current ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('');
}

async function loadJobsPage(patch = {}, pushHistory = true) {
  Object.assign(paginationState.feed, patch);
  const st = paginationState.feed;
  const seq = ++paginationSeq.feed;
  if (pushHistory && currentTab === 'feed') syncUrlFromState('feed');

  const container = $('jobsFeedContainer');
  if (container) { container.setAttribute('aria-busy', 'true'); renderSkeletons('jobsFeedContainer', 'card', 3); }

  const qs = new URLSearchParams({
    paginated: '1', page: String(st.page), limit: String(st.limit), sort: st.sort
  });
  if (st.search) qs.set('search', st.search);
  if (st.recommendation !== 'all') qs.set('recommendation', st.recommendation);
  if (st.profile !== 'all') qs.set('profile', st.profile);
  if (st.location) qs.set('location', st.location);
  if (st.experience) qs.set('experience', st.experience);
  if (st.status !== 'all') qs.set('status', st.status);

  try {
    const res = await api(`/api/jobs?${qs.toString()}`, { signal: AbortSignal.timeout(15000) });
    if (seq !== paginationSeq.feed) return;
    const items = Array.isArray(res) ? res : (res.items || []);
    const meta = res.pagination || { page: 1, limit: st.limit, total: items.length, totalPages: 1, hasPrev: false, hasNext: false, from: items.length ? 1 : 0, to: items.length };
    st.page = meta.page;

    const prevJobs = jobs;
    jobs = items;
    if (!items.length) {
      container.innerHTML = `<div class="empty-state"><span>No jobs match your current filters.</span><button type="button" class="btn btn-secondary btn-sm" onclick="resetJobFilters()">Clear filters</button></div>`;
    } else {
      const savedSearch = $('jobSearch')?.value;
      const savedRec = $('recFilter')?.value;
      const savedStatus = $('statusFilter')?.value;
      if ($('jobSearch')) $('jobSearch').value = '';
      if ($('recFilter')) $('recFilter').value = 'all';
      if ($('statusFilter')) $('statusFilter').value = 'all';
      renderJobFeed();
      if ($('jobSearch')) $('jobSearch').value = savedSearch || '';
      if ($('recFilter')) $('recFilter').value = savedRec || 'all';
      if ($('statusFilter')) $('statusFilter').value = savedStatus || 'all';
    }
    if (!prevJobs.length) jobs = items;
    renderPaginationBar('jobsPagination', meta, next => loadJobsPage(next));
  } catch (err) {
    if (seq !== paginationSeq.feed) return;
    sectionError('jobsFeedContainer', `Could not load jobs. ${err.message}`);
    renderPaginationBar('jobsPagination', null, () => {});
  } finally {
    if (seq === paginationSeq.feed) container?.setAttribute('aria-busy', 'false');
  }
}

async function loadApplicationsPage(patch = {}, pushHistory = true) {
  Object.assign(paginationState.applications, patch);
  const st = paginationState.applications;
  const seq = ++paginationSeq.applications;
  if (pushHistory && currentTab === 'applications') syncUrlFromState('applications');

  const container = $('applicationsTableContainer');
  if (container) { container.setAttribute('aria-busy', 'true'); renderSkeletons('applicationsTableContainer', 'row', 4); }

  const qs = new URLSearchParams({
    paginated: '1', page: String(st.page), limit: String(st.limit), sort: st.sort
  });
  if (st.search) qs.set('search', st.search);
  if (st.stage !== 'all') qs.set('stage', st.stage);

  try {
    const res = await api(`/api/jobs?${qs.toString()}`, { signal: AbortSignal.timeout(15000) });
    if (seq !== paginationSeq.applications) return;
    const items = Array.isArray(res) ? res : (res.items || []);
    const meta = res.pagination || { page: 1, limit: st.limit, total: items.length, totalPages: 1, hasPrev: false, hasNext: false, from: items.length ? 1 : 0, to: items.length };
    st.page = meta.page;

    if (!items.length) {
      container.innerHTML = `<div class="empty-state"><span>No applications match this filter.</span></div>`;
    } else {
      container.innerHTML = `
        <table class="apps-table">
          <thead>
            <tr>
              <th>Company</th>
              <th>Position</th>
              <th>Application Date</th>
              <th>Selected CV</th>
              <th>Status</th>
              <th>Next Follow-up</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${items.map(j => {
              const p = j.parsed || {};
              const stage = mapPipelineDisplayStage(j) || j.status || 'Saved';
              const isSent = j.status === 'Email sent' || Boolean(j.sentAt);
              const appDate = j.pipeline?.appliedAt || j.sentAt || j.scheduledAt || j.createdAt;
              return `
                <tr>
                  <td data-label="Company"><strong>${escapeHtml(p.company || 'Not specified')}</strong></td>
                  <td data-label="Position">${escapeHtml(p.title || 'Untitled Position')}</td>
                  <td data-label="Date">${escapeHtml(formatDateShort(appDate))}</td>
                  <td data-label="Selected CV">${escapeHtml(profileNameById(j.selectedProfileId))}</td>
                  <td data-label="Status"><span class="badge ${stageBadgeClass(stage)}">${escapeHtml(stage)}</span></td>
                  <td data-label="Follow-up">${escapeHtml(j.pipeline?.followUpAt || '—')}</td>
                  <td data-label="Actions">
                    <div class="card-actions">
                      <button type="button" class="btn btn-secondary btn-sm" onclick="openPipelineModal('${escapeHtml(j.id)}')">Update</button>
                      ${!isSent ? `<button type="button" class="btn btn-secondary btn-sm" onclick="openEmailModal('${escapeHtml(j.id)}')">Email</button>` : `<span class="badge badge-neutral">Protected</span>`}
                    </div>
                  </td>
                </tr>`;
            }).join('')}
          </tbody>
        </table>`;
    }
    renderPaginationBar('appsPagination', meta, next => loadApplicationsPage(next));
  } catch (err) {
    if (seq !== paginationSeq.applications) return;
    sectionError('applicationsTableContainer', `Could not load applications. ${err.message}`);
    renderPaginationBar('appsPagination', null, () => {});
  } finally {
    if (seq === paginationSeq.applications) container?.setAttribute('aria-busy', 'false');
  }
}

async function loadScheduledPage(patch = {}, pushHistory = true) {
  Object.assign(paginationState.scheduled, patch);
  const st = paginationState.scheduled;
  const seq = ++paginationSeq.scheduled;
  if (pushHistory && currentTab === 'scheduled') syncUrlFromState('scheduled');

  const container = $('scheduledList');
  if (container) { container.setAttribute('aria-busy', 'true'); renderSkeletons('scheduledList', 'row', 3); }

  const qs = new URLSearchParams({
    paginated: '1', page: String(st.page), limit: String(st.limit), sort: st.sort
  });
  if (st.search) qs.set('search', st.search);

  try {
    const res = await api(`/api/scheduled?${qs.toString()}`, { signal: AbortSignal.timeout(15000) });
    if (seq !== paginationSeq.scheduled) return;
    const items = Array.isArray(res) ? res : (res.items || []);
    const meta = res.pagination || { page: 1, limit: st.limit, total: items.length, totalPages: 1, hasPrev: false, hasNext: false, from: items.length ? 1 : 0, to: items.length };
    st.page = meta.page;

    scheduledJobs = items;
    if (!items.length) {
      container.innerHTML = `<div class="empty-state"><span>No scheduled emails match your filter.</span></div>`;
    } else {
      renderScheduledQueue();
    }
    renderPaginationBar('scheduledPagination', meta, next => loadScheduledPage(next));
  } catch (err) {
    if (seq !== paginationSeq.scheduled) return;
    sectionError('scheduledList', `Could not load scheduled emails. ${err.message}`);
    renderPaginationBar('scheduledPagination', null, () => {});
  } finally {
    if (seq === paginationSeq.scheduled) container?.setAttribute('aria-busy', 'false');
  }
}

window.resetJobFilters = () => {
  if ($('jobSearch')) $('jobSearch').value = '';
  if ($('recFilter')) $('recFilter').value = 'all';
  if ($('profileFilter')) $('profileFilter').value = 'all';
  if ($('locationFilter')) $('locationFilter').value = '';
  if ($('experienceFilter')) $('experienceFilter').value = '';
  if ($('statusFilter')) $('statusFilter').value = 'all';
  if ($('sortFilter')) $('sortFilter').value = 'latest';
  loadJobsPage({ page: 1, search: '', recommendation: 'all', profile: 'all', location: '', experience: '', status: 'all', sort: 'latest' });
};

let feedSearchTimer;
for (const id of ['jobSearch', 'locationFilter', 'experienceFilter']) {
  $(id)?.addEventListener('input', () => {
    clearTimeout(feedSearchTimer);
    feedSearchTimer = setTimeout(() => {
      loadJobsPage({
        page: 1,
        search: $('jobSearch')?.value.trim() || '',
        location: $('locationFilter')?.value.trim() || '',
        experience: $('experienceFilter')?.value.trim() || ''
      });
    }, 250);
  });
}
for (const [id, key] of [['recFilter', 'recommendation'], ['profileFilter', 'profile'], ['statusFilter', 'status'], ['sortFilter', 'sort']]) {
  $(id)?.addEventListener('change', () => loadJobsPage({ page: 1, [key]: $(id).value }));
}

let appsSearchTimer;
$('appsSearch')?.addEventListener('input', () => {
  clearTimeout(appsSearchTimer);
  appsSearchTimer = setTimeout(() => loadApplicationsPage({ page: 1, search: $('appsSearch').value.trim() }), 250);
});
$('appsSort')?.addEventListener('change', () => loadApplicationsPage({ page: 1, sort: $('appsSort').value }));
$('stageFilterRow')?.addEventListener('click', e => {
  const chip = e.target.closest('[data-stage-filter]');
  if (!chip) return;
  loadApplicationsPage({ page: 1, stage: chip.dataset.stageFilter });
});

let schedSearchTimer;
$('scheduledSearch')?.addEventListener('input', () => {
  clearTimeout(schedSearchTimer);
  schedSearchTimer = setTimeout(() => loadScheduledPage({ page: 1, search: $('scheduledSearch').value.trim() }), 250);
});
$('scheduledSort')?.addEventListener('change', () => loadScheduledPage({ page: 1, sort: $('scheduledSort').value }));

const _origSwitchTab = window.switchTab;
window.switchTab = tabId => {
  _origSwitchTab(tabId);
  populateProfileFilterOptions();
  syncUrlFromState(tabId);
  if (tabId === 'feed') loadJobsPage({}, false);
  if (tabId === 'applications') loadApplicationsPage({}, false);
  if (tabId === 'scheduled') loadScheduledPage({}, false);
};

window.addEventListener('popstate', () => {
  const tab = readStateFromUrl();
  _origSwitchTab(tab);
  if (tab === 'feed') loadJobsPage({}, false);
  if (tab === 'applications') loadApplicationsPage({}, false);
  if (tab === 'scheduled') loadScheduledPage({}, false);
});

// ── Auth Session Bootstrap & Logout ──
async function initAuth() {
  try {
    const res = await fetch('/api/auth/me', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) {
      window.location.replace('/login.html');
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (!data.authenticated) {
      window.location.replace('/login.html');
      return;
    }
    csrfToken = data.csrfToken || '';
    const initialTab = readStateFromUrl();
    if (initialTab !== 'dashboard') window.switchTab(initialTab);
    await refresh();
    populateProfileFilterOptions();
  } catch {
    window.location.replace('/login.html');
  }
}

$('logoutBtn')?.addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}
    });
  } finally {
    csrfToken = '';
    window.location.replace('/login.html');
  }
});

initAuth();
