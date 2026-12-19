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

// In-memory session API key (never persisted in localStorage or read from URL query params)
let sessionApiKey = '';
let apiKeyPromptPromise = null;

function promptForApiKey() {
  if (!apiKeyPromptPromise) {
    apiKeyPromptPromise = Promise.resolve()
      .then(() => window.prompt('API Key required for access. Please enter your APP_API_KEY:'))
      .then(entered => entered?.trim() || '')
      .finally(() => { apiKeyPromptPromise = null; });
  }
  return apiKeyPromptPromise;
}

// API Client
async function api(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  if (sessionApiKey && !headers['X-API-Key'] && !headers['Authorization']) {
    headers['X-API-Key'] = sessionApiKey;
  }

  let r = await fetch(url, { ...options, headers });
  let enteredApiKey = '';
  if (r.status === 401) {
    sessionApiKey = '';
    enteredApiKey = await promptForApiKey();
    if (enteredApiKey) {
      sessionApiKey = enteredApiKey;
      headers['X-API-Key'] = enteredApiKey;
      r = await fetch(url, { ...options, headers });
      if (r.status === 401) sessionApiKey = '';
    }
  }

  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && enteredApiKey) {
      throw new Error('Invalid APP_API_KEY. Check the Production value in Vercel and redeploy before retrying.');
    }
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
  scheduled: 'Scheduled Queue',
  applications: 'Sent Applications History',
  settings: 'Settings & CV Profiles'
};

window.switchTab = tabId => {
  currentTab = tabId;
  document.querySelectorAll('.nav-tab').forEach(b => {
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
  if (tabId === 'scheduled') renderScheduledQueue();
  if (tabId === 'applications') renderApplicationsTable();
};

document.querySelectorAll('.nav-tab').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// Refresh All Data
async function refresh() {
  $('mainContent')?.setAttribute('aria-busy', 'true');
  ['recentJobs', 'recentActivity', 'jobsFeedContainer', 'scheduledList', 'applicationsTableContainer'].forEach(id => $(id)?.setAttribute('aria-busy', 'true'));
  try {
    const [health, profiles, jobList, scheduledList, apps] = await Promise.all([
      api('/api/health'),
      api('/api/profiles'),
      api('/api/jobs'),
      api('/api/scheduled'),
      api('/api/applications')
    ]);

    applicantName = health.applicantName || 'Applicant';
    $('applicantDisplay').textContent = `${applicantName} · Assistant`;
    if ($('sidebarUserName')) $('sidebarUserName').textContent = applicantName;
    if ($('userAvatar')) {
      const initials = applicantName.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() || 'LK';
      $('userAvatar').textContent = initials;
    }

    profilesList = profiles || [];
    jobs = jobList || [];
    scheduledJobs = scheduledList || [];
    applications = apps || [];

    // Update Status Indicators
    updateStatusPills(health);

    // Update Badges & Counters
    $('badge-jobs').textContent = jobs.length;
    $('badge-scheduled').textContent = scheduledJobs.length;
    $('badge-apps').textContent = applications.length;

    // Render Views
    renderDashboardStats();
    renderJobFeed();
    renderScheduledQueue();
    renderApplicationsTable();
    renderSettingsView(health);
    $('refreshNotice')?.classList.add('hidden');
  } catch (err) {
    console.error('Refresh error:', err);
    if ($('refreshNotice')) {
      $('refreshNotice').textContent = `Could not refresh JobFlow data: ${err.message}. Use Refresh to try again.`;
      $('refreshNotice').classList.remove('hidden');
    }
  } finally {
    $('mainContent')?.setAttribute('aria-busy', 'false');
    ['recentJobs', 'recentActivity', 'jobsFeedContainer', 'scheduledList', 'applicationsTableContainer'].forEach(id => $(id)?.setAttribute('aria-busy', 'false'));
  }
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
function renderDashboardStats() {
  $('stat-total-jobs').textContent = jobs.length;
  $('stat-sent-apps').textContent = applications.length;
  $('stat-scheduled-apps').textContent = scheduledJobs.length;

  const topMatch = jobs.length
    ? Math.round(jobs.reduce((acc, j) => acc + (j.ranking?.[0]?.score || 0), 0) / jobs.length)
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

  // Render CV Profiles
  const profilesContainer = $('profilesListContainer');
  profilesContainer.innerHTML = profilesList.map(p => `
    <div class="profile-preview-card">
      <strong>${escapeHtml(p.name)}</strong>
      <span>Attached PDF: <code>${escapeHtml(p.displayName || p.name + '.pdf')}</code></span>
    </div>
  `).join('');
}

// VALIDATION & PREVIEW HANDLERS
let currentValidationResult = null;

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
    const res = await api('/api/validate', {
      method: 'POST',
      body: JSON.stringify({ text, sourceUrl: $('sourceUrl').value.trim() })
    });

    currentValidationResult = { text, sourceUrl: $('sourceUrl').value.trim(), ...res };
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
        sourceUrl: currentValidationResult.sourceUrl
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
    const job = await api('/api/analyze', {
      method: 'POST',
      body: JSON.stringify({ text, sourceUrl: $('sourceUrl').value.trim() })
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
window.openEmailModal = async id => {
  const j = jobs.find(x => x.id === id);
  if (!j) return;
  currentJobId = id;

  const p = j.parsed || {};
  $('modalJobSubtitle').textContent = `${p.title || 'Position'} @ ${p.company || 'Company'} · Source: ${j.source}`;

  $('profileSelect').innerHTML = profilesList.map(pr => `
    <option value="${pr.id}" ${pr.id === j.selectedProfileId ? 'selected' : ''}>${escapeHtml(pr.name)}</option>
  `).join('');

  $('toEmail').value = j.recipient || p.email || '';
  $('emailSubject').value = j.emailDraft?.subject || '';
  $('emailBody').value = j.emailDraft?.body || '';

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
};

function setAttachmentLabel() {
  const selId = $('profileSelect').value;
  const match = profilesList.find(p => p.id === selId);
  $('attachmentName').textContent = match?.displayName || 'Resume PDF';
}

// DYNAMIC ROLE-SPECIFIC EMAIL GENERATOR ON PROFILE CHANGE
$('profileSelect').addEventListener('change', async () => {
  setAttachmentLabel();
  const j = jobs.find(x => x.id === currentJobId);
  if (!j) return;

  const targetId = $('profileSelect').value;
  try {
    const res = await api(`/api/jobs/${currentJobId}/generate-email`, {
      method: 'POST',
      body: JSON.stringify({ profileId: targetId })
    });
    if (res.subject) $('emailSubject').value = res.subject;
    if (res.body) $('emailBody').value = res.body;
  } catch (err) {
    console.error('Role email generation error:', err);
  }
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
