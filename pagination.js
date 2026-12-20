const ALLOWED_LIMITS = [10, 20, 50];
const DEFAULT_LIMIT = 10;

function escapeRegex(value = '') {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parsePaginationParams(query = {}) {
  const rawPage = Number.parseInt(query.page, 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

  const rawLimit = Number.parseInt(query.limit, 10);
  const limit = ALLOWED_LIMITS.includes(rawLimit) ? rawLimit : DEFAULT_LIMIT;

  return { page, limit };
}

function buildPaginationMeta({ page, limit, total }) {
  const safeTotal = Math.max(0, Number(total) || 0);
  const totalPages = safeTotal === 0 ? 1 : Math.ceil(safeTotal / limit);
  const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
  const skip = (safePage - 1) * limit;
  const from = safeTotal === 0 ? 0 : skip + 1;
  const to = safeTotal === 0 ? 0 : Math.min(safeTotal, skip + limit);

  return {
    page: safePage,
    limit,
    total: safeTotal,
    totalPages,
    hasPrev: safePage > 1,
    hasNext: safePage < totalPages,
    from,
    to,
    skip
  };
}

function normalizeSort(sort = 'latest') {
  const s = String(sort || 'latest').toLowerCase().trim();
  if (s === 'score' || s === 'highest_match' || s === 'match') return 'score';
  if (s === 'company' || s === 'company_asc') return 'company';
  return 'latest';
}

function matchesJobFilters(job = {}, filters = {}) {
  if (job.isTelegramConfig) return false;
  const p = job.parsed || {};
  const best = (job.ranking || [])[0] || {};

  if (filters.search) {
    const q = filters.search.toLowerCase();
    const haystack = `${p.title || ''} ${p.company || ''} ${p.location || ''}`.toLowerCase();
    if (!haystack.includes(q)) return false;
  }

  if (filters.recommendation && filters.recommendation !== 'all') {
    const rec = best.recommendation || 'Do not apply';
    if (rec !== filters.recommendation) return false;
  }

  if (filters.profile && filters.profile !== 'all') {
    const selectedOrRec = job.selectedProfileId || job.recommendedProfileId || best.id || '';
    const hasSkill = Array.isArray(p.skills) && p.skills.some(s => String(s).toLowerCase() === filters.profile.toLowerCase());
    if (selectedOrRec !== filters.profile && !hasSkill) return false;
  }

  if (filters.location && filters.location !== 'all') {
    const loc = String(p.location || '').toLowerCase();
    if (!loc.includes(filters.location.toLowerCase())) return false;
  }

  if (filters.experience && filters.experience !== 'all') {
    const exp = String(p.experience || '').toLowerCase();
    if (!exp.includes(filters.experience.toLowerCase())) return false;
  }

  if (filters.status && filters.status !== 'all') {
    if (job.status !== filters.status) return false;
  }

  if (filters.stage && filters.stage !== 'all') {
    const pStage = job.pipeline?.stage;
    const mapped = pStage === 'Offer' ? 'Offer'
      : pStage === 'Interview' ? 'Interview'
      : (pStage === 'Rejected' || pStage === 'Withdrawn') ? 'Rejected'
      : (job.status === 'Email sent' || job.sentAt || pStage === 'Applied' || pStage === 'Follow-up Due') ? 'Email sent'
      : job.status === 'Scheduled' ? 'Scheduled'
      : (job.status === 'Saved' || pStage === 'Shortlisted' || pStage === 'Ready to Apply') ? 'Saved'
      : null;
    if (mapped !== filters.stage) return false;
  }

  return true;
}

function compareJobs(sort = 'latest') {
  const mode = normalizeSort(sort);
  return (a, b) => {
    let diff = 0;
    if (mode === 'score') {
      diff = (b.ranking?.[0]?.score || 0) - (a.ranking?.[0]?.score || 0);
    } else if (mode === 'company') {
      diff = String(a.parsed?.company || '').localeCompare(String(b.parsed?.company || ''), undefined, { sensitivity: 'base' });
    } else {
      diff = new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    }
    if (diff !== 0) return diff;
    return String(a.id || a.jobId || '').localeCompare(String(b.id || b.jobId || ''));
  };
}

function hasPaginationQuery(query = {}) {
  return ['page', 'limit', 'search', 'sort', 'recommendation', 'profile', 'location', 'experience', 'status', 'stage', 'paginated']
    .some(k => query[k] !== undefined && query[k] !== '');
}

module.exports = {
  ALLOWED_LIMITS,
  DEFAULT_LIMIT,
  escapeRegex,
  parsePaginationParams,
  buildPaginationMeta,
  normalizeSort,
  matchesJobFilters,
  compareJobs,
  hasPaginationQuery
};
