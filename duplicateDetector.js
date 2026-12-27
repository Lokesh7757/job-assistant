const crypto = require('crypto');

const COMPANY_SUFFIX_RE = /\b(?:private limited|pvt\.?\s*ltd\.?|limited|ltd\.?|incorporated|inc\.?|llc|llp|corp\.?|corporation|co\.?|company|plc|gmbh|technologies|technology|tech|solutions|services|systems|consulting|group)\b/gi;

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'with', 'at', 'by', 'from',
  'as', 'is', 'are', 'be', 'this', 'that', 'will', 'you', 'your', 'we', 'our', 'who', 'have',
  'has', 'can', 'may', 'should', 'must', 'about', 'role', 'job', 'position', 'opportunity',
  'apply', 'email', 'send', 'resume', 'cv', 'please', 'contact', 'hr', 'recruiter'
]);

function normalizeText(value = '') {
  return String(value || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, ' ')
    .replace(/[^a-z0-9.+#/\s-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCompany(value = '') {
  const base = normalizeText(value)
    .replace(COMPANY_SUFFIX_RE, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return base || normalizeText(value);
}

function normalizeTitle(value = '') {
  return normalizeText(value)
    .replace(/\bnode\s*\.?\s*js\b/g, 'nodejs')
    .replace(/\breact\s*\.?\s*js\b/g, 'reactjs')
    .replace(/\bnext\s*\.?\s*js\b/g, 'nextjs')
    .replace(/\bvue\s*\.?\s*js\b/g, 'vuejs')
    .replace(/\bfull[\s-]+stack\b/g, 'fullstack')
    .replace(/\bfront[\s-]+end\b/g, 'frontend')
    .replace(/\bback[\s-]+end\b/g, 'backend')
    .replace(/\bsr\.?\b/g, 'senior')
    .replace(/\bjr\.?\b/g, 'junior')
    .replace(/\bsoftware\s+dev(?:eloper)?\b/g, 'software developer')
    .replace(/[^a-z0-9+#\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeLocation(value = '') {
  const cleaned = normalizeText(value)
    .replace(/\b(?:india|remote\s*[-–]?\s*india)\b/g, match => match.includes('remote') ? 'remote' : '')
    .replace(/\b(?:bangalore|bengaluru)\b/g, 'bengaluru')
    .replace(/\b(?:bombay|mumbai)\b/g, 'mumbai')
    .replace(/\b(?:gurgaon|gurugram)\b/g, 'gurugram')
    .replace(/\b(?:new\s+delhi|delhi\s+ncr|ncr)\b/g, 'delhi')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned;
}

function tokenizeDescription(text = '') {
  const normalized = normalizeText(text)
    .replace(/[^a-z0-9+#\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return [];
  return normalized
    .split(' ')
    .filter(token => token.length >= 2 && !STOP_WORDS.has(token));
}

function buildDescriptionFingerprint(text = '') {
  const tokens = tokenizeDescription(text);
  if (tokens.length < 4) return '';
  const uniqueSorted = Array.from(new Set(tokens)).sort();
  return crypto.createHash('sha256').update(uniqueSorted.join(' ')).digest('hex');
}

function jaccardSimilarity(tokensA, tokensB) {
  if (!tokensA.length || !tokensB.length) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function extractCanonicalUrl(url = '', normalizeJobUrlFn, linkedInIdentityFn) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  const normalized = normalizeJobUrlFn ? normalizeJobUrlFn(raw) : raw.toLowerCase().replace(/[/?#]+$/, '');
  const linkedInId = linkedInIdentityFn ? linkedInIdentityFn(normalized) : '';
  return linkedInId || normalized;
}

function buildOpportunitySignals(job = {}, opts = {}) {
  const parsed = job.parsed || {};
  const rawUrl = job.linkedinUrl || job.sourceUrl || parsed.linkedinUrl || parsed.url || '';
  const canonicalUrl = extractCanonicalUrl(rawUrl, opts.normalizeJobUrl, opts.linkedInJobIdentityUrl);
  const company = normalizeCompany(parsed.company || job.company || '');
  const title = normalizeTitle(parsed.title || job.title || '');
  const location = normalizeLocation(parsed.location || parsed.details?.location || job.location || '');
  const rawDescription = parsed.raw || parsed.description || job.description || '';
  const descriptionTokens = tokenizeDescription(rawDescription);
  const descriptionFingerprint = job.descriptionFingerprint || buildDescriptionFingerprint(rawDescription);
  const recipientEmail = String(job.recipient || parsed.email || '').toLowerCase().trim();

  return {
    canonicalUrl,
    company,
    title,
    location,
    rawDescription,
    descriptionTokens,
    descriptionFingerprint,
    recipientEmail
  };
}

function hasDifferentExplicitLocations(locA, locB) {
  if (!locA || !locB) return false;
  if (locA === locB) return false;
  if (locA.includes(locB) || locB.includes(locA)) return false;
  return true;
}

/**
 * Evaluate whether `candidateJob` duplicates any job in `existingJobs`.
 * Recipient email is strictly a supporting signal — NEVER sufficient on its own.
 */
function evaluateDuplicate(candidateJob = {}, existingJobs = [], options = {}) {
  const excludeId = options.excludeJobId || candidateJob.id || candidateJob.jobId || null;
  const cand = buildOpportunitySignals(candidateJob, options);

  let bestPossible = null;

  for (const existing of existingJobs) {
    if (!existing) continue;
    const existingId = existing.id || existing.jobId;
    if (excludeId && existingId === excludeId) continue;

    const ex = buildOpportunitySignals(existing, options);
    const sameUrl = Boolean(cand.canonicalUrl && ex.canonicalUrl && cand.canonicalUrl === ex.canonicalUrl);
    const differentExplicitUrls = Boolean(cand.canonicalUrl && ex.canonicalUrl && cand.canonicalUrl !== ex.canonicalUrl);
    const sameCompany = Boolean(cand.company && ex.company && cand.company === ex.company);
    const sameTitle = Boolean(cand.title && ex.title && cand.title === ex.title);
    const sameLocation = Boolean(cand.location && ex.location && cand.location === ex.location);
    const diffLocation = hasDifferentExplicitLocations(cand.location, ex.location);
    const sameEmail = Boolean(cand.recipientEmail && ex.recipientEmail && cand.recipientEmail === ex.recipientEmail);

    const exactDescMatch = Boolean(
      cand.descriptionFingerprint && ex.descriptionFingerprint &&
      cand.descriptionFingerprint === ex.descriptionFingerprint
    );
    const descSimilarity = (cand.descriptionTokens.length >= 4 && ex.descriptionTokens.length >= 4)
      ? jaccardSimilarity(cand.descriptionTokens, ex.descriptionTokens)
      : 0;
    const substantiallyIdenticalDesc = exactDescMatch || descSimilarity >= 0.85;

    const signals = {
      sameUrl,
      sameCompany,
      sameTitle,
      sameLocation,
      differentLocation: diffLocation,
      sameRecipientEmail: sameEmail,
      descriptionSimilarity: Number(descSimilarity.toFixed(3)),
      exactDescriptionMatch: exactDescMatch
    };

    // Exact duplicate Rule 1: Same canonical source URL
    if (sameUrl) {
      return {
        classification: 'exact_duplicate',
        matchedJob: existing,
        matchedJobId: existingId,
        reasons: ['Same canonical job source URL.'],
        signals
      };
    }

    // Different companies or different roles are always separate opportunities,
    // even if they share the exact same recruitment email address.
    if (!sameCompany || !sameTitle) {
      continue;
    }

    // Same company and role, but explicitly different locations (unless URL matched above)
    if (diffLocation) {
      continue;
    }

    // Exact duplicate Rule 2: Same company, role, location and substantially identical description
    if (sameLocation && substantiallyIdenticalDesc) {
      return {
        classification: 'exact_duplicate',
        matchedJob: existing,
        matchedJobId: existingId,
        reasons: ['Same company, role, location, and substantially identical job description.'],
        signals
      };
    }

    // Possible duplicate Rule 1: Same company and role, missing/incomplete source URL on either side
    const incompleteUrl = !cand.canonicalUrl || !ex.canonicalUrl;
    if (sameLocation && incompleteUrl && !substantiallyIdenticalDesc) {
      const reasons = ['Same company, role, and location with an incomplete or unavailable source URL.'];
      if (sameEmail) reasons.push('Shares the same recruitment email address (supporting signal).');
      if (!bestPossible) {
        bestPossible = {
          classification: 'possible_duplicate',
          matchedJob: existing,
          matchedJobId: existingId,
          reasons,
          signals
        };
      }
      continue;
    }

    // Possible duplicate Rule 2: Same company and role, changed description (even if URLs differ or are absent)
    if (!differentExplicitUrls || !substantiallyIdenticalDesc) {
      const reasons = [
        descSimilarity > 0
          ? 'Same company and role with a changed or different job description.'
          : 'Same company and role; job description could not be confirmed identical.'
      ];
      if (sameEmail) reasons.push('Shares the same recruitment email address (supporting signal).');
      if (!bestPossible) {
        bestPossible = {
          classification: 'possible_duplicate',
          matchedJob: existing,
          matchedJobId: existingId,
          reasons,
          signals
        };
      }
    }
  }

  if (bestPossible) return bestPossible;

  return {
    classification: 'none',
    matchedJob: null,
    matchedJobId: null,
    reasons: [],
    signals: {}
  };
}

module.exports = {
  normalizeText,
  normalizeCompany,
  normalizeTitle,
  normalizeLocation,
  tokenizeDescription,
  buildDescriptionFingerprint,
  jaccardSimilarity,
  buildOpportunitySignals,
  evaluateDuplicate
};
