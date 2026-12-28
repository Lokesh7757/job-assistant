require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const nodemailer = require('nodemailer');
const { initDatabase, db } = require('./db');
const { getPipeline, updatePipeline, TRANSITIONS } = require('./applicationPipeline');
const { refreshSavedRankings } = require('./rankingRefresh');
const { extractJobDetails, mergeJobDetails, isValidJobUrl, isValidJobTitle, cleanCandidateTitle } = require('./jobDetails');
const { buildDescriptionFingerprint, evaluateDuplicate } = require('./duplicateDetector');
const { extractJobFromUrl, detectPlatform, validateSourceUrl } = require('./urlExtractor');
const {
  isValidProfileId,
  slugifyProfileId,
  sanitizeDisplayFilename,
  isPathInsideDir,
  resolveSafeFileInDir,
  decodeBase64Pdf,
  storePdfSafely
} = require('./cvStorage');
const pdfUploadJson = express.json({ limit: '15mb' });
const { hasPaginationQuery } = require('./pagination');
let smtpTransportFactory = options => nodemailer.createTransport(options);
const DEFAULT_MAX_CONFIRMED_RETRIES = 2;
const inFlightDuplicateKeys = new Set();

const ROOT = __dirname;
const RESUMES_DIR = process.env.NODE_ENV === 'test' && process.env.JOBFLOW_TEST_RESUMES_DIR
  ? path.resolve(process.env.JOBFLOW_TEST_RESUMES_DIR) : path.resolve(ROOT, 'resumes');
const PORT = Number(process.env.PORT || 3000);

function cleanText(s = '') {
  return String(s || '').replace(/\r/g, '').trim();
}

// .env is optional. Never load .env.example as runtime configuration.

const {
  SESSION_COOKIE_NAME,
  constantTimeEquals,
  hashToken,
  generateRandomToken,
  parseCookies,
  getSessionTtlMs,
  buildSessionCookie,
  clearSessionCookie,
  createLoginRateLimiter,
  validateAdminCredentials,
  verifyAppApiKey,
  verifyCronSecret
} = require('./auth');
const loginRateLimiter = createLoginRateLimiter();

const app = express();

// Security: HTTP Response Headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none';"
  );
  next();
});

// Security: Request Limits & Static Serving
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(ROOT, 'public')));

// Security: CSRF & Origin Verification for Mutating Requests
app.use((req, res, next) => {
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) {
    const origin = req.headers.origin || req.headers.referer;
    if (origin) {
      try {
        const originUrl = new URL(origin);
        const host = req.headers.host;
        if (originUrl.host !== host) {
          return res.status(403).json({ error: 'Forbidden: Cross-site request rejected.' });
        }
      } catch {
        return res.status(403).json({ error: 'Forbidden: Invalid request origin.' });
      }
    }
  }
  next();
});

// Security: Sliding Window Rate Limiter for Sensitive Actions
const emailSendTracker = new Map();
function rateLimitEmailSending(req, res, next) {
  const ip = req.ip || req.connection.remoteAddress || 'local';
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const maxEmails = 15;

  let timestamps = emailSendTracker.get(ip) || [];
  timestamps = timestamps.filter(t => now - t < windowMs);

  if (timestamps.length >= maxEmails) {
    const retryAfterMin = Math.ceil((windowMs - (now - timestamps[0])) / 60000);
    return res.status(429).json({
      error: `Rate limit reached. Maximum ${maxEmails} emails per 15 minutes. Try again in ${retryAfterMin} minute(s).`
    });
  }

  timestamps.push(now);
  emailSendTracker.set(ip, timestamps);
  next();
}

// Import Advanced Explainable Matching Engine
const {
  PROFILES,
  scoreProfilesAdvanced,
  separateRequiredAndPreferredSkills,
  classifyRole,
  checkMandatoryRequirements,
  validateJobDescription,
  buildRoleSpecificEmail
} = require('./matchingEngine');

// Lazy DB init for Vercel serverless — delegates single-flight & warm-reconnect to db.initDatabase()
function sanitizeLogMessage(message = '') {
  return String(message || '').replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[redacted-mongodb-uri]');
}

async function ensureDatabase() {
  return initDatabase();
}
app.use('/api', async (req, res, next) => {
  try {
    await ensureDatabase();
    next();
  } catch (err) {
    const details = {
      phase: err?.dbPhase || 'init',
      errorName: err?.name || 'Error',
      error: sanitizeLogMessage(err?.message)
    };
    if (err?.code !== undefined && err?.code !== null && err?.code !== '') {
      details.errorCode = err.code;
    } else if (err?.codeName) {
      details.errorCode = err.codeName;
    }
    logSchedulerEvent('error', 'db_init_middleware', details);
    res.status(503).json({ error: 'Database temporarily unavailable.' });
  }
});

// Authentication helpers attached per request
async function resolveRequestAuth(req) {
  if (verifyAppApiKey(req)) {
    return { type: 'api_key', username: 'api-client' };
  }
  const cookies = parseCookies(req.headers.cookie || '');
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const session = await db.getAuthSessionByHash(hashToken(rawToken));
  if (!session) return null;
  return {
    type: 'session',
    username: session.username,
    csrfToken: session.csrfToken,
    tokenHash: session.tokenHash
  };
}

// Public Auth Routes (browser login / logout / session check)
app.post('/api/auth/login', async (req, res) => {
  const limit = loginRateLimiter.check(req);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    return res.status(429).json({ error: 'Too many login attempts. Please try again later.' });
  }

  try {
    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const check = validateAdminCredentials(username, password);
    if (!check.configured) {
      return res.status(503).json({ error: 'Authentication is not configured on the server.' });
    }
    if (!check.valid) {
      loginRateLimiter.recordFailure(req);
      return res.status(401).json({ error: 'Invalid username or password.' });
    }

    loginRateLimiter.reset(req);

    // Session fixation prevention: invalidate any prior session cookie
    const existingCookies = parseCookies(req.headers.cookie || '');
    if (existingCookies[SESSION_COOKIE_NAME]) {
      await db.deleteAuthSessionByHash(hashToken(existingCookies[SESSION_COOKIE_NAME])).catch(() => {});
    }

    const newToken = generateRandomToken(32);
    const csrfToken = generateRandomToken(24);
    const ttlMs = getSessionTtlMs();
    const expiresAt = new Date(Date.now() + ttlMs);

    await db.createAuthSession({
      tokenHash: hashToken(newToken),
      username: username.trim(),
      csrfToken,
      expiresAt
    });

    res.setHeader('Set-Cookie', buildSessionCookie(newToken, Math.floor(ttlMs / 1000)));
    return res.json({ ok: true, username: username.trim(), csrfToken });
  } catch {
    return res.status(500).json({ error: 'Authentication failed.' });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  try {
    const cookies = parseCookies(req.headers.cookie || '');
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (rawToken) {
      const tokenHash = hashToken(rawToken);
      const session = await db.getAuthSessionByHash(tokenHash);
      if (session) {
        const suppliedCsrf = req.headers['x-csrf-token'];
        if (suppliedCsrf && !constantTimeEquals(String(suppliedCsrf), session.csrfToken)) {
          return res.status(403).json({ error: 'Invalid CSRF token.' });
        }
        await db.deleteAuthSessionByHash(tokenHash);
      }
    }
    res.setHeader('Set-Cookie', clearSessionCookie());
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: 'Could not sign out.' });
  }
});

app.get('/api/auth/me', async (req, res) => {
  try {
    const auth = await resolveRequestAuth(req);
    if (!auth) return res.status(401).json({ error: 'Authentication required.' });
    return res.json({
      authenticated: true,
      type: auth.type,
      username: auth.username,
      ...(auth.csrfToken ? { csrfToken: auth.csrfToken } : {})
    });
  } catch {
    return res.status(500).json({ error: 'Could not verify session.' });
  }
});

// Global API Authorization Middleware
// Public: /api/health (minimal), /api/auth/login, /api/auth/logout, /api/auth/me
// Cron-only: /api/cron/dispatch-due, /api/scheduler/dispatch-due (verified by CRON_SECRET inside handler)
// All other /api/* routes require either valid browser session cookie (+ CSRF token on mutations) or Bearer APP_API_KEY
app.use('/api', async (req, res, next) => {
  const p = req.path;
  if (
    p === '/health' ||
    p === '/auth/login' ||
    p === '/auth/logout' ||
    p === '/auth/me' ||
    p === '/cron/dispatch-due' ||
    p === '/scheduler/dispatch-due'
  ) {
    return next();
  }

  try {
    const auth = await resolveRequestAuth(req);
    if (!auth) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (auth.type === 'session' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const csrfHeader = String(req.headers['x-csrf-token'] || '');
      if (!csrfHeader || !constantTimeEquals(csrfHeader, auth.csrfToken)) {
        return res.status(403).json({ error: 'Invalid or missing CSRF token.' });
      }
    }
    req.auth = auth;
    return next();
  } catch {
    return res.status(500).json({ error: 'Authorization check failed.' });
  }
});

async function getAllProfiles() {
  const detailsList = await db.getCandidateProfiles();
  const byId = new Map(detailsList.map(d => [d.profileId, d]));

  const builtIn = PROFILES.map(p => {
    const saved = byId.get(p.id) || {};
    return {
      ...p,
      isCustom: false,
      resumeFile: saved.resumeFile || p.resumeFile,
      displayName: saved.displayName || p.displayName || saved.resumeFile || p.resumeFile,
      checksum: saved.checksum || null,
      sizeBytes: saved.sizeBytes || null,
      uploadedAt: saved.uploadedAt || null,
      previousVersions: Array.isArray(saved.previousVersions) ? saved.previousVersions : [],
      details: saved
    };
  });

  const custom = detailsList
    .filter(d => d.isCustom && d.profileId && d.profileName && !PROFILES.some(base => base.id === d.profileId))
    .map(d => ({
      id: d.profileId,
      name: d.profileName,
      isCustom: true,
      resumeFile: d.resumeFile || '',
      displayName: d.displayName || d.resumeFile || `${d.profileName}.pdf`,
      checksum: d.checksum || null,
      sizeBytes: d.sizeBytes || null,
      uploadedAt: d.uploadedAt || null,
      previousVersions: Array.isArray(d.previousVersions) ? d.previousVersions : [],
      details: d
    }));

  return [...builtIn, ...custom];
}

function resolveResumePath(profile, preferredResumeFile = null) {
  if (!profile) return null;

  if (preferredResumeFile) {
    const pinned = resolveSafeFileInDir(RESUMES_DIR, preferredResumeFile);
    if (pinned) return pinned;
  }

  const candidates = [
    profile.resumeFile,
    `${profile.id}.pdf`,
    profile.displayName
  ];
  if (!profile.isCustom) {
    candidates.push('Lokesh_Khankari.pdf');
  }

  for (const filename of candidates) {
    if (!filename) continue;
    const resolved = resolveSafeFileInDir(RESUMES_DIR, filename);
    if (resolved) return resolved;
  }

  if (!profile.isCustom && isValidProfileId(profile.id)) {
    try {
      const files = fs.readdirSync(RESUMES_DIR);
      const match = files.find(f => f.toLowerCase().includes(profile.id) && f.toLowerCase().endsWith('.pdf'));
      if (match) {
        const resolved = resolveSafeFileInDir(RESUMES_DIR, match);
        if (resolved) return resolved;
      }
    } catch {}
  }

  return null;
}

function firstMatch(text, regex) {
  const m = text.match(regex);
  return m && m[1] ? cleanText(m[1]) : '';
}

function sanitizeJobTitle(rawTitle) {
  const cleaned = cleanCandidateTitle(rawTitle || '');
  if (!cleaned || !isValidJobTitle(rawTitle, { allowWithoutRoleKeyword: true })) return '';
  return cleaned.slice(0, 90);
}

function sanitizeLocation(loc = '') {
  return loc.replace(/^s\s*[:\-–]\s*/i, '').replace(/[|•].*$/, '').trim();
}

function parseJob(raw, sourceText = '') {
  const text = cleanText(raw);

  const primary = extractJobDetails(text);
  const secondary = extractJobDetails(sourceText);
  const { details, conflicts } = mergeJobDetails(primary, secondary);
  const title = details.title ? sanitizeJobTitle(details.title, '') : '';
  const experience = details.experience || text.match(/💼\s*([^\n|•]+)/)?.[1]?.trim() || '';
  const salary = firstMatch(text, /(?:💰|salary|ctc|budget|pay)\s*[:\-–]?\s*([^\n|•]+)/i).replace(/^[^\w\s]+/u, '').trim();

  const email = firstMatch(text, /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);

  // Extract LinkedIn job URL with priority, then fall back to any HTTPS URL
  const linkedinMatch = text.match(/https?:\/\/(?:www\.)?linkedin\.com\/jobs\/[^\s)\]>]+/i);
  const linkedinUrl = linkedinMatch ? linkedinMatch[0].replace(/[.,]+$/, '') : '';
  const anyUrlMatch = text.match(/https?:\/\/[^\s)\]>]+/i);
  const anyUrl = anyUrlMatch ? anyUrlMatch[0].replace(/[.,]+$/, '') : '';
  // Use LinkedIn URL first; otherwise use any URL found in the text
  const url = linkedinUrl || anyUrl;

  const { requiredSkills, preferredSkills, allSkills } = separateRequiredAndPreferredSkills(text, title);
  const roleClassification = classifyRole(title, text);
  const mandatoryCheck = checkMandatoryRequirements({ experience, raw: text });
  return {
    title,
    company: details.company,
    location: sanitizeLocation(details.location),
    experience,
    salary,
    email: details.email || email,
    url,
    linkedinUrl,
    skills: details.skills.length ? details.skills : allSkills,
    requiredSkills: details.requiredSkills.length ? details.requiredSkills : requiredSkills,
    preferredSkills: details.preferredSkills.length ? details.preferredSkills : preferredSkills,
    details: { ...details, conflicts },
    unmetRequirements: mandatoryCheck.unmetRequirements,
    roleClassification: roleClassification.category,
    roleLabel: roleClassification.label,
    raw: text
  };
}

async function scoreProfiles(job) {
  return scoreProfilesAdvanced(job, undefined, await db.getCandidateProfiles());
}

async function buildEmail(job, profile) {
  const details = (await db.getCandidateProfiles()).find(p => p.profileId === profile.id) || {};
  return buildRoleSpecificEmail(job, profile, details);
}

function makeId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeJobUrl(rawUrl = '') {
  const trimmed = cleanText(rawUrl);
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    let host = u.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
    if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) host = 'linkedin.com';

    // Strip common tracking & session query parameters
    const trackingParams = new Set([
      'trk', 'trkinfo', 'refid', 'trackingid', 'fbclid', 'gclid',
      'mc_cid', 'mc_eid', 'lipi', 'midtoken', 'midsig', 'otptoken',
      'ebp', 'ref', 'source'
    ]);
    for (const key of Array.from(u.searchParams.keys())) {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || trackingParams.has(lower)) {
        u.searchParams.delete(key);
      }
    }

    // Keep meaningful path segments (including LinkedIn's job slug and ID).
    // Tracking is removed above; fragments are intentionally not part of job identity.
    const pathname = u.pathname.replace(/\/+$/, '') || '/';

    u.searchParams.sort();
    const qs = u.searchParams.toString();
    return `https://${host}${pathname}${qs ? `?${qs}` : ''}`;
  } catch {
    return trimmed.toLowerCase().replace(/[/?#]+$/, '');
  }
}

function linkedInJobIdentityUrl(normalizedUrl) {
  try {
    const u = new URL(normalizedUrl);
    if (u.hostname !== 'linkedin.com') return '';
    const match = u.pathname.match(/^\/jobs\/view\/(?:.*-)?(\d[a-z0-9]{7,})\/?$/i);
    return match ? `https://linkedin.com/jobs/view/${match[1].toLowerCase()}` : '';
  } catch {
    return '';
  }
}

function buildJobFingerprint(parsed = {}, canonicalUrl = '') {
  const title = cleanText(parsed.title || '').toLowerCase();
  const company = cleanText(parsed.company || '').toLowerCase();
  const normUrl = normalizeJobUrl(canonicalUrl);
  // LinkedIn may expose the same vacancy through a slugged URL or an ID-only URL.
  // Use the full job ID for identity while leaving the stored canonical URL intact.
  const identityUrl = linkedInJobIdentityUrl(normUrl) || normUrl;
  const rawFp = `${title}|${company}|${identityUrl}`;
  if (rawFp.replace(/\|/g, '').trim().length <= 5) return undefined;
  return rawFp;
}

async function analyzeAndSave(raw, source = 'manual', sourceUrl = '', sourceText = '', meta = {}) {
  if (!isValidJobUrl(sourceUrl)) throw new Error('Enter a valid HTTP or HTTPS job URL.');
  const parsed = parseJob(raw, sourceText);
  const validation = validateJobDescription(raw, sourceUrl, parsed);

  if (!validation.isValid) {
    const err = new Error(validation.error);
    err.validation = validation;
    throw err;
  }

  const ranking = await scoreProfiles(parsed);
  const chosen = ranking[0];
  const allProfiles = await getAllProfiles();
  const profile = allProfiles.find(p => p.id === chosen.id) || allProfiles[0];
  const rawEmail = await buildEmail(parsed, chosen);
  const email = { subject: rawEmail.subject, body: rawEmail.body };

  // Determine the best LinkedIn URL: sourceUrl passed by caller takes priority
  const isLinkedIn = u => /linkedin\.com/i.test(u);
  const candidateUrl = isLinkedIn(sourceUrl) ? sourceUrl
    : (parsed.linkedinUrl || sourceUrl || parsed.url || '');
  const canonicalUrl = candidateUrl ? normalizeJobUrl(candidateUrl) : '';
  const descriptionFingerprint = buildDescriptionFingerprint(parsed.raw || raw);
  const urlValidation = sourceUrl ? validateSourceUrl(sourceUrl) : { valid: false };
  const sourcePlatform = meta.sourcePlatform || (urlValidation.valid ? detectPlatform(urlValidation.url) : '');
  const extractedAt = meta.extractedAt || (sourceUrl ? new Date().toISOString() : null);

  const fingerprint = buildJobFingerprint(parsed, canonicalUrl);

  // Intelligent opportunity-based duplicate check across existing pipeline jobs
  const allExisting = await db.getAllJobs();
  const candidateCheck = {
    sourceUrl: canonicalUrl,
    originalSourceUrl: sourceUrl,
    linkedinUrl: isLinkedIn(parsed.linkedinUrl) ? normalizeJobUrl(parsed.linkedinUrl)
      : (isLinkedIn(sourceUrl) ? normalizeJobUrl(sourceUrl) : ''),
    parsed,
    descriptionFingerprint,
    recipient: parsed.email || ''
  };
  const dupCheck = evaluateDuplicate(candidateCheck, allExisting, {
    normalizeJobUrl,
    linkedInJobIdentityUrl
  });

  if (dupCheck.classification === 'exact_duplicate' && dupCheck.matchedJob) {
    return {
      ...dupCheck.matchedJob,
      duplicate: true,
      duplicateType: 'exact_duplicate',
      matchedJobId: dupCheck.matchedJobId,
      warnings: dupCheck.reasons
    };
  }

  const generatedId = makeId();
  const duplicateWarnings = dupCheck.classification === 'possible_duplicate'
    ? dupCheck.reasons.map(r => `Possible duplicate: ${r}`)
    : [];

  const job = {
    id: generatedId,
    jobId: generatedId,
    createdAt: new Date().toISOString(),
    source,
    sourceUrl: canonicalUrl,
    originalSourceUrl: sourceUrl,
    sourcePlatform,
    extractedAt,
    linkedinUrl: candidateCheck.linkedinUrl,
    descriptionFingerprint,
    parsed,
    ranking,
    selectedProfileId: profile.id,
    selectedResumeFile: profile.resumeFile,
    emailDraft: email,
    recipient: parsed.email || '',
    status: 'Needs review',
    ...(fingerprint ? { fingerprint } : {}),
    failureReason: '',
    validationWarnings: [
      ...duplicateWarnings,
      ...(validation.warnings || []),
      ...((!parsed.title || parsed.details?.titleConfidence === 'low')
        ? ['Job title could not be extracted confidently; please review manually.']
        : [])
    ],
    qualityScore: validation.checks?.qualityScore || 50,
    jobValidationScore: validation.checks?.qualityScore ?? 50
  };

  const inserted = await db.insertJobIfFingerprintFree(job);
  if (inserted.duplicate) {
    return {
      ...inserted.job,
      duplicate: true,
      duplicateType: 'exact_duplicate',
      matchedJobId: inserted.job.id || inserted.job.jobId,
      warnings: ['Duplicate job: An identical posting exists in your pipeline.']
    };
  }
  return {
    ...inserted.job,
    ...(dupCheck.classification === 'possible_duplicate' ? {
      possibleDuplicate: true,
      duplicateType: 'possible_duplicate',
      matchedJobId: dupCheck.matchedJobId,
      duplicateReasons: dupCheck.reasons
    } : {})
  };
}

// Structured scheduler logging (never logs secrets, tokens, or message bodies)
function logSchedulerEvent(level, stage, details = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    component: 'scheduler',
    stage,
    ...(details.eventId ? { eventId: details.eventId } : {}),
    ...(details.attemptId ? { attemptId: details.attemptId } : {}),
    ...(details.jobId ? { jobId: details.jobId } : {}),
    ...(details.error ? { error: details.error } : {}),
    ...(details.classification ? { classification: details.classification } : {}),
    ...(typeof details.dueCount === 'number' ? { dueCount: details.dueCount } : {}),
    ...(typeof details.dispatched === 'number' ? { dispatched: details.dispatched } : {}),
    ...(typeof details.failed === 'number' ? { failed: details.failed } : {}),
    ...(typeof details.recovered === 'number' ? { recovered: details.recovered } : {})
  };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

// Consistent UTC parser and IST display helper (Asia/Kolkata = UTC+5:30)
function parseScheduledAtUTC(input) {
  if (!input) return null;
  const parsed = input instanceof Date ? new Date(input.getTime()) : new Date(String(input).trim());
  if (isNaN(parsed.getTime())) return null;
  return parsed;
}

function toISTString(date) {
  if (!date) return '';
  const parsed = parseScheduledAtUTC(date);
  if (!parsed) return '';
  return parsed.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true
  });
}

// Idempotency key generator for email attempts
function generateIdempotencyKey(jobId, recipient, scheduleOrContext) {
  const raw = `${jobId}|${String(recipient || '').toLowerCase().trim()}|${scheduleOrContext || 'direct'}`;
  return crypto.createHash('sha256').update(raw).digest('hex');
}

// Core Email Sender Function with Durable Attempt Tracking (Outbox / Idempotency Pattern)
async function sendEmailForJob(job, customData = {}) {
  const testTransport = Boolean(smtpTransportFactory.__testTransport);
  if (process.env.NODE_ENV === 'test' && !testTransport) {
    throw new Error('REAL_EMAIL_BLOCKED_IN_TEST: Real SMTP email delivery is forbidden during tests.');
  }
  const applicantName = testTransport ? 'JobFlow Test' : (cleanText(process.env.USER_FULL_NAME) || 'Applicant');
  const gmailUser = testTransport ? 'test-sender@example.invalid' : cleanText(process.env.GMAIL_USER);
  const gmailPass = testTransport ? 'test-only-password' : cleanText(process.env.GMAIL_APP_PASSWORD);

  if (!smtpTransportFactory.__testTransport && (!gmailUser || !gmailPass)) {
    const configErr = new Error('Gmail is not configured. Set GMAIL_USER and GMAIL_APP_PASSWORD in your environment variables.');
    configErr.statusCode = 500;
    configErr.exposeMessage = true;
    throw configErr;
  }

  const rawTo = cleanText(customData.to || job.recipient || job.parsed?.email);
  const rawSubject = cleanText(customData.subject || job.emailDraft?.subject).replace(/[\r\n]+/g, ' ');
  const rawBody = typeof customData.body === 'string' ? customData.body : job.emailDraft?.body;
  const targetProfileId = customData.profileId || job.selectedProfileId;

  const emailRegex = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
  if (!rawTo || !emailRegex.test(rawTo) || /[\r\n]/.test(rawTo)) {
    const err = new Error('Invalid HR/recruiter email address.');
    err.statusCode = 400;
    throw err;
  }
  if (!rawSubject || !rawBody) {
    const err = new Error('Email subject and body are required.');
    err.statusCode = 400;
    throw err;
  }

  const allProfiles = await getAllProfiles();
  const profile = allProfiles.find(p => p.id === targetProfileId) || allProfiles.find(p => p.id === 'fullstack') || allProfiles[0];
  const keepHistoricalFile = Boolean(job.selectedResumeFile && (!customData.profileId || customData.profileId === job.selectedProfileId));
  const safeResumePath = resolveResumePath(profile, keepHistoricalFile ? job.selectedResumeFile : null);

  if (!safeResumePath || !isPathInsideDir(RESUMES_DIR, safeResumePath) || !fs.existsSync(safeResumePath)) {
    const err = new Error('Selected CV PDF was not found in resumes folder.');
    err.statusCode = 400;
    throw err;
  }

  // JF-144: Job-level idempotency hard gate across scheduled and manual sends.
  const jobLatestAttempts = await db.getLatestAttemptsByJob(job.id);
  const acceptedJobAttempt = jobLatestAttempts.find(a => a.status === 'accepted_by_provider');
  if (acceptedJobAttempt) {
    job.status = 'Email sent';
    job.sentAt = acceptedJobAttempt.completedAt || acceptedJobAttempt.startedAt || new Date().toISOString();
    job.messageId = acceptedJobAttempt.providerMessageId || '';
    job.scheduledAt = null;
    await db.saveJob(job);
    await db.addApplication({
      appId: makeId(),
      jobId: job.id,
      company: job.parsed?.company || 'Not specified',
      title: job.parsed?.title || 'Not specified',
      recipient: acceptedJobAttempt.recipient || rawTo,
      profileId: profile.id,
      selectedResumeFile: path.basename(safeResumePath),
      status: 'Email sent',
      sentAt: job.sentAt,
      messageId: acceptedJobAttempt.providerMessageId || ''
    }).catch(() => {});
    console.log(`ℹ️ Provider acceptance already recorded for job ${job.id}. Skipping send.`);
    return {
      alreadyDelivered: true,
      info: { messageId: acceptedJobAttempt.providerMessageId },
      job,
      attempt: acceptedJobAttempt
    };
  }
  if (jobLatestAttempts.some(a => a.status === 'in_flight')) {
    throw new Error('A prior send attempt for this job is still in progress or unresolved. Reconcile its outcome before another send.');
  }
  if (jobLatestAttempts.some(a => a.status === 'ambiguous')) {
    throw new Error('A prior send attempt for this job is ambiguous; reconcile its outcome before another send.');
  }

  // Idempotency Check: Prevent duplicate email transmission for this specific key
  const scheduleContext = customData.eventId
    ? `${customData.eventId}|attempt-${Number(customData.attemptNumber || 1)}`
    : (job.scheduledAt ? new Date(job.scheduledAt).toISOString() : `instant-${customData.clientNonce || job.id}`);
  const idempotencyKey = generateIdempotencyKey(job.id, rawTo, scheduleContext);

  const priorAttempt = await db.findEmailAttempt(idempotencyKey);
  if (priorAttempt && priorAttempt.status === 'accepted_by_provider') {
    job.status = 'Email sent';
    job.sentAt = priorAttempt.completedAt || priorAttempt.startedAt || new Date().toISOString();
    job.messageId = priorAttempt.providerMessageId || '';
    job.scheduledAt = null;
    await db.saveJob(job);
    console.log(`ℹ️ Provider acceptance already recorded for job ${job.id}. Skipping send.`);
    return {
      alreadyDelivered: true,
      info: { messageId: priorAttempt.providerMessageId },
      job,
      attempt: priorAttempt
    };
  }

  if (priorAttempt && priorAttempt.status === 'in_flight') {
    throw new Error('A prior send attempt is still in progress or unresolved. Reconcile its outcome before another send.');
  }
  if (priorAttempt && priorAttempt.status === 'ambiguous') {
    throw new Error('Prior send attempt is ambiguous; reconcile its outcome before another send.');
  }
  if (priorAttempt && priorAttempt.status === 'confirmed_failure' && !customData.authorizedRetry) {
    throw new Error('Prior send attempt failed; a controlled retry must be authorized by the scheduler.');
  }

  // JF-144: Recheck scheduled-event ownership before acquiring the per-job send lock.
  if (customData.eventId && customData.workerId) {
    const stillOwns = await db.ownsScheduledEvent(customData.eventId, customData.workerId);
    if (!stillOwns) {
      throw new Error(`Scheduled event ${customData.eventId} ownership lost before SMTP dispatch.`);
    }
  }

  // JF-144: Acquire dedicated mutable per-job send lock with monotonic fencingToken.
  const attemptId = makeId();
  const lockOwnerId = customData.workerId || `manual-${makeId()}`;
  const lockResult = await db.acquireJobSendLock(job.id, {
    ownerId: lockOwnerId,
    eventId: customData.eventId || '',
    attemptId,
    leaseMs: customData.lockLeaseMs
  });
  if (!lockResult.acquired) {
    const activeLock = lockResult.lock;
    if (activeLock && activeLock.status === 'accepted') {
      job.status = 'Email sent';
      job.messageId = activeLock.providerMessageId || job.messageId || '';
      job.scheduledAt = null;
      await db.saveJob(job);
      return {
        alreadyDelivered: true,
        info: { messageId: activeLock.providerMessageId || '' },
        job,
        lock: activeLock
      };
    }
    if (activeLock && activeLock.status === 'ambiguous') {
      throw new Error('Per-job send lock is in ambiguous state; reconcile its outcome before another send.');
    }
    throw new Error('Another worker currently holds the send lock for this job. Skipping duplicate send.');
  }
  const { fencingToken } = lockResult.lock;

  // Record In-Flight Attempt in append-only Outbox Collection
  if (!priorAttempt) {
    try {
      await db.appendEmailAttemptOutcome({
        attemptId,
        jobId: job.id,
        idempotencyKey,
        recipient: rawTo,
        subject: rawSubject,
        status: 'in_flight',
        startedAt: new Date(),
        eventId: customData.eventId || ''
      });
    } catch (attemptErr) {
      await db.transitionJobSendLock(job.id, lockOwnerId, fencingToken, 'release_before_smtp', {
        error: attemptErr.message
      }).catch(() => {});
      throw attemptErr;
    }
  }

  let info;
  try {
    const transporter = smtpTransportFactory({
      service: 'gmail',
      auth: {
        user: gmailUser,
        pass: gmailPass.replace(/\s/g, '')
      }
    });

    info = await transporter.sendMail({
      from: `"${applicantName}" <${gmailUser}>`,
      to: rawTo,
      subject: rawSubject,
      text: rawBody,
      attachments: [
        {
          filename: profile.displayName || path.basename(safeResumePath),
          path: safeResumePath,
          contentType: 'application/pdf'
        }
      ]
    });

  } catch (smtpErr) {
    // Record Failure in Attempt Trail and transition send lock safely using fencingToken
    const confirmed = Boolean(smtpErr.responseCode && Number(smtpErr.responseCode) >= 400 && Number(smtpErr.responseCode) < 600);
    const outcome = confirmed ? 'confirmed_failure' : 'ambiguous';
    await db.finishEmailAttempt(attemptId, {
      status: outcome,
      failureClass: confirmed ? 'provider_rejection' : 'ambiguous_transport_outcome',
      providerResponse: smtpErr.response || '',
      error: smtpErr.message
    });
    await db.transitionJobSendLock(job.id, lockOwnerId, fencingToken, outcome, {
      error: smtpErr.message
    });
    throw smtpErr;
  }

  // A database failure after SMTP acceptance must never be classified as a rejection.
  await db.finishEmailAttempt(attemptId, {
    status: 'accepted_by_provider',
    providerMessageId: info.messageId || '',
    providerResponse: info.response || ''
  });
  await db.transitionJobSendLock(job.id, lockOwnerId, fencingToken, 'accepted_by_provider', {
    providerMessageId: info.messageId || ''
  });

  job.status = 'Email sent';
  job.sentAt = new Date().toISOString();
  job.recipient = rawTo;
  job.emailDraft = { ...job.emailDraft, subject: rawSubject, body: rawBody };
  job.messageId = info.messageId;
  job.scheduledAt = null;
  job.failureReason = '';

  await db.saveJob(job);

  const applicationRecord = {
    appId: makeId(),
    jobId: job.id,
    company: job.parsed?.company || 'Not specified',
    title: job.parsed?.title || 'Not specified',
    recipient: rawTo,
    profileId: profile.id,
    selectedResumeFile: path.basename(safeResumePath),
    status: 'Email sent',
    sentAt: new Date().toISOString(),
    messageId: info.messageId
  };

  await db.addApplication(applicationRecord);
  return { info, job, applicationRecord };
}

function isSchedulerDisabled() {
  // Stability-first default: automatic scheduled dispatch is opt-in via SCHEDULER_ENABLED=true.
  return process.env.SCHEDULER_ENABLED !== 'true' ||
    process.env.JOBFLOW_DISABLE_SCHEDULER === 'true' ||
    process.env.NODE_ENV === 'test';
}

// Core Scheduled Dispatcher with Crash Recovery & Heartbeat Logging
async function dispatchDueScheduledJobs(options = {}) {
  if (isSchedulerDisabled() && !options.allowWhenDisabled) {
    return { disabled: true, dispatched: 0, failed: 0, errors: [], recovered: 0 };
  }
  if (!db.isInitialized()) {
    const err = new Error('SCHEDULER_DB_UNINITIALIZED: Cannot dispatch scheduled jobs before database initialization.');
    logSchedulerEvent('error', 'db_check', { error: err.message });
    throw err;
  }
  const results = { dispatched: 0, failed: 0, errors: [], recovered: 0 };
  try {
    results.recovered = await db.recoverExpiredScheduledEvents(options);
    const dueEvents = await db.getDueScheduledEvents();

    // Record scheduler heartbeat
    await db.recordHeartbeat('scheduler', {
      dueCount: dueEvents ? dueEvents.length : 0,
      timestamp: new Date().toISOString()
    }, 'Vercel / Scheduled dispatch tick');

    if (!dueEvents || dueEvents.length === 0) return results;

    const workerId = `scheduler-${makeId()}`;
    logSchedulerEvent('info', 'due_events_found', { dueCount: dueEvents.length });
    for (const candidate of dueEvents) {
      const event = await db.claimScheduledEvent(candidate.eventId, workerId);
      if (!event) continue;

      const claimedJob = await db.getJobById(event.jobId);
      if (!claimedJob) {
        logSchedulerEvent('warn', 'job_missing', { eventId: event.eventId, jobId: event.jobId });
        await db.transitionScheduledEvent(event.eventId, workerId, 'cancelled', 'Associated job not found.');
        continue;
      }
      if (!(await db.ownsScheduledEvent(event.eventId, workerId))) continue;
      if (claimedJob.status === 'Email sent' || claimedJob.sentAt) {
        logSchedulerEvent('info', 'already_sent_skip', { eventId: event.eventId, jobId: claimedJob.id });
        await db.transitionScheduledEvent(event.eventId, workerId, 'processed', 'Job already marked Email sent.');
        continue;
      }

      const payload = event.payload || {};
      claimedJob.recipient = payload.recipient || claimedJob.recipient;
      claimedJob.selectedProfileId = payload.profileId || claimedJob.selectedProfileId;
      claimedJob.emailDraft = { ...claimedJob.emailDraft, subject: payload.subject || claimedJob.emailDraft?.subject, body: payload.body || claimedJob.emailDraft?.body };
      claimedJob.status = 'Sending';
      await db.saveJob(claimedJob);

      try {
        if (!(await db.ownsScheduledEvent(event.eventId, workerId))) continue;
        logSchedulerEvent('info', 'smtp_send_start', { eventId: event.eventId, jobId: claimedJob.id });
        const sendResult = await sendEmailForJob(claimedJob, { ...payload, eventId: event.eventId, workerId, attemptNumber: (event.retryCount || 0) + 1, authorizedRetry: (event.retryCount || 0) > 0 });
        const latestAttempt = sendResult?.attempt || await db.findLatestAttemptForEvent(event.eventId);
        results.dispatched++;
        logSchedulerEvent('info', 'smtp_send_accepted', { eventId: event.eventId, attemptId: latestAttempt?.attemptId, jobId: claimedJob.id });

        // Update outbox event and write audit log
        await db.transitionScheduledEvent(event.eventId, workerId, 'processed');
        await db.logActivity({
          entityType: 'job',
          entityId: claimedJob.id,
          action: 'dispatched',
          details: { eventId: event.eventId, attemptId: latestAttempt?.attemptId || null, title: claimedJob.parsed?.title },
          performedBy: 'scheduler'
        });
      } catch (sendErr) {
        const attempt = await db.findLatestAttemptForEvent(event.eventId);
        const ambiguous = attempt?.status === 'ambiguous' || attempt?.status === 'in_flight';
        const retryable = attempt?.status === 'confirmed_failure' && (event.retryCount || 0) < DEFAULT_MAX_CONFIRMED_RETRIES;
        const classification = ambiguous ? 'ambiguous' : (attempt?.status === 'accepted_by_provider' ? 'accepted_by_provider' : 'confirmed_failure');

        logSchedulerEvent('error', 'smtp_send_failed', {
          eventId: event.eventId,
          attemptId: attempt?.attemptId,
          jobId: claimedJob.id,
          classification,
          error: sendErr.message
        });

        results.failed++;
        results.errors.push({
          id: claimedJob.id,
          eventId: event.eventId,
          attemptId: attempt?.attemptId || null,
          stage: 'smtp_send_failed',
          classification,
          error: sendErr.message
        });

        if (attempt?.status === 'accepted_by_provider') {
          // Leave the claim for recovery to finish the remaining database updates.
          await db.logActivity({ entityType: 'job', entityId: claimedJob.id, action: 'dispatch_recovery_needed', details: { eventId: event.eventId, attemptId: attempt?.attemptId || null }, performedBy: 'scheduler' });
          continue;
        }

        claimedJob.failureReason = sendErr.message;
        if (ambiguous) {
          claimedJob.status = 'Ambiguous';
          await db.saveJob(claimedJob);
          await db.transitionScheduledEvent(event.eventId, workerId, 'ambiguous', sendErr.message);
        } else if (retryable) {
          const updatedEvent = await db.incrementScheduledEventRetry(event.eventId, workerId, sendErr.message, options.retryBackoffMs ?? null);
          claimedJob.status = 'Scheduled';
          if (updatedEvent?.scheduledAt) claimedJob.scheduledAt = new Date(updatedEvent.scheduledAt).toISOString();
          await db.saveJob(claimedJob);
        } else {
          claimedJob.status = 'Schedule failed';
          await db.saveJob(claimedJob);
          await db.transitionScheduledEvent(event.eventId, workerId, 'failed', sendErr.message);
        }

        await db.logActivity({
          entityType: 'job',
          entityId: claimedJob.id,
          action: 'dispatch_failed',
          details: { eventId: event.eventId, attemptId: attempt?.attemptId || null, error: sendErr.message, classification, retryable },
          performedBy: 'scheduler'
        });
      }
    }
  } catch (err) {
    logSchedulerEvent('error', 'dispatch_tick', { error: err.message });
    throw err;
  }
  return results;
}

// Background Email Scheduler Worker (Runs every 20 seconds in persistent mode)
let schedulerRunning = false;
let schedulerInterval = null;
function startEmailScheduler() {
  if (!db.isInitialized()) {
    throw new Error('SCHEDULER_INIT_ERROR: Cannot start email scheduler before database initialization succeeds.');
  }
  if (isSchedulerDisabled()) {
    console.log('⏸️ Background email scheduler disabled (scheduler-disabled mode).');
    return false;
  }
  if (schedulerRunning) return false;
  schedulerRunning = true;

  console.log('⏰ Background email scheduler initialized (20s interval).');
  schedulerInterval = setInterval(async () => {
    await dispatchDueScheduledJobs();
  }, 20000);
  if (schedulerInterval.unref) schedulerInterval.unref();
  return true;
}

// API Routes
// Public liveness endpoint — returns full integration details only when authenticated
app.get('/api/health', async (req, res) => {
  const auth = await resolveRequestAuth(req).catch(() => null);
  if (!auth) {
    return res.json({ ok: true });
  }
  const applicantName = cleanText(process.env.USER_FULL_NAME || process.env.APPLICANT_NAME) || 'Applicant';
  res.json({
    ok: true,
    applicantName,
    telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    gmailConfigured: Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD),
    mongoConfigured: Boolean(process.env.MONGODB_URI),
    mongoConnected: db.isConnected(),
    dbConnected: db.isConnected(),
    dbInitialized: db.isInitialized(),
    storageMode: db.getStorageMode(),
    schedulerEnabled: !isSchedulerDisabled(),
    migrationError: db.getMigrationError() || null
  });
});

app.get('/api/profiles', async (_req, res) => {
  try {
    const profiles = await getAllProfiles();
    res.json(profiles.map(p => {
      const file = resolveResumePath(p);
      const stat = file ? fs.statSync(file) : null;
      const previousVersions = (p.previousVersions || []).map(v => ({
        resumeFile: v.resumeFile,
        displayName: v.displayName || v.resumeFile,
        uploadedAt: v.uploadedAt || v.replacedAt || null,
        sizeBytes: v.sizeBytes || null,
        fileAvailable: Boolean(resolveSafeFileInDir(RESUMES_DIR, v.resumeFile))
      }));
      return {
        id: p.id,
        name: p.name,
        isCustom: Boolean(p.isCustom),
        resumeFile: p.resumeFile || (file ? path.basename(file) : ''),
        displayName: p.displayName || (file ? path.basename(file) : ''),
        fileAvailable: Boolean(stat),
        sizeBytes: p.sizeBytes || stat?.size || null,
        updatedAt: p.uploadedAt || stat?.mtime || null,
        previousVersions,
        details: p.details || {}
      };
    }));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/profiles', pdfUploadJson, async (req, res) => {
  try {
    const name = cleanText(req.body?.name);
    const fileName = req.body?.fileName;
    const mimeType = req.body?.mimeType || '';
    const buffer = decodeBase64Pdf(req.body?.dataBase64);

    if (!name || name.length < 2 || name.length > 80) {
      return res.status(400).json({ error: 'Profile name must be between 2 and 80 characters.' });
    }
    if (!buffer) {
      return res.status(400).json({ error: 'A valid base64-encoded PDF file is required.' });
    }

    const profileId = slugifyProfileId(name);
    const stored = await storePdfSafely(RESUMES_DIR, profileId, { fileName, mimeType, buffer });

    const record = {
      profileId,
      isCustom: true,
      profileName: name,
      resumeFile: stored.resumeFile,
      displayName: stored.displayName,
      checksum: stored.checksum,
      sizeBytes: stored.sizeBytes,
      uploadedAt: stored.uploadedAt,
      previousVersions: [],
      skills: [],
      verifiedAt: null
    };
    const saved = await db.saveCandidateProfile(record);

    let recalculation;
    try { recalculation = await refreshSavedRankings(db); }
    catch { recalculation = { pending: true }; }

    res.status(201).json({
      id: profileId,
      name,
      isCustom: true,
      resumeFile: saved.resumeFile,
      displayName: saved.displayName,
      fileAvailable: true,
      sizeBytes: saved.sizeBytes,
      updatedAt: saved.uploadedAt,
      previousVersions: [],
      details: saved,
      recalculation
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.post('/api/profiles/:id/pdf', pdfUploadJson, async (req, res) => {
  const profileId = req.params.id;
  if (!isValidProfileId(profileId)) return res.status(400).json({ error: 'Invalid CV profile ID.' });
  try {
    const profiles = await getAllProfiles();
    const profile = profiles.find(p => p.id === profileId);
    if (!profile) return res.status(404).json({ error: 'Unknown CV profile.' });

    const buffer = decodeBase64Pdf(req.body?.dataBase64);
    if (!buffer) return res.status(400).json({ error: 'A valid base64-encoded PDF file is required.' });

    const stored = await storePdfSafely(RESUMES_DIR, profileId, {
      fileName: req.body?.fileName,
      mimeType: req.body?.mimeType || '',
      buffer
    });

    const previousVersions = Array.isArray(profile.previousVersions) ? [...profile.previousVersions] : [];
    const currentFile = resolveResumePath(profile);
    const currentFileName = profile.resumeFile || (currentFile ? path.basename(currentFile) : '');
    if (currentFileName && currentFileName !== stored.resumeFile) {
      let currentStat = null;
      try { currentStat = currentFile ? fs.statSync(currentFile) : null; } catch {}
      previousVersions.unshift({
        resumeFile: currentFileName,
        displayName: profile.displayName || currentFileName,
        checksum: profile.checksum || null,
        sizeBytes: profile.sizeBytes || currentStat?.size || null,
        uploadedAt: profile.uploadedAt || currentStat?.mtime || null,
        replacedAt: new Date().toISOString()
      });
    }

    const updated = {
      ...profile.details,
      profileId,
      isCustom: Boolean(profile.isCustom),
      profileName: profile.isCustom ? profile.name : undefined,
      resumeFile: stored.resumeFile,
      displayName: stored.displayName,
      checksum: stored.checksum,
      sizeBytes: stored.sizeBytes,
      uploadedAt: stored.uploadedAt,
      previousVersions: previousVersions.slice(0, 20)
    };
    const saved = await db.saveCandidateProfile(updated);

    let recalculation;
    try { recalculation = await refreshSavedRankings(db); }
    catch { recalculation = { pending: true }; }

    res.json({
      id: profileId,
      name: profile.name,
      isCustom: Boolean(profile.isCustom),
      resumeFile: saved.resumeFile,
      displayName: saved.displayName,
      fileAvailable: true,
      sizeBytes: saved.sizeBytes,
      updatedAt: saved.uploadedAt,
      previousVersions: saved.previousVersions || [],
      recalculation
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.get('/api/profiles/:id/pdf', async (req, res) => {
  const profileId = req.params.id;
  if (!isValidProfileId(profileId)) return res.status(400).json({ error: 'Invalid CV profile ID.' });
  try {
    const profiles = await getAllProfiles();
    const profile = profiles.find(p => p.id === profileId);
    if (!profile) return res.status(404).json({ error: 'CV PDF not found.' });

    let file = null;
    let downloadName = profile.displayName || `${profile.id}.pdf`;
    const requestedVersion = typeof req.query.version === 'string' ? req.query.version.trim() : '';
    if (requestedVersion) {
      const match = (profile.previousVersions || []).find(v => v.resumeFile === requestedVersion);
      if (!match && requestedVersion !== profile.resumeFile) {
        return res.status(404).json({ error: 'Requested PDF version not found for this profile.' });
      }
      file = resolveSafeFileInDir(RESUMES_DIR, requestedVersion);
      downloadName = match?.displayName || profile.displayName || path.basename(requestedVersion);
    } else {
      file = resolveResumePath(profile);
      if (file) downloadName = profile.displayName || path.basename(file);
    }
    if (!file) return res.status(404).json({ error: 'CV PDF not found.' });

    const safeDownloadName = sanitizeDisplayFilename(downloadName);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'application/pdf');
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeDownloadName.replace(/"/g, '')}"`);
    return res.sendFile(file);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/profiles/:id/review-pdf', async (req, res) => {
  const profileId = req.params.id;
  if (!isValidProfileId(profileId)) return res.status(400).json({ error: 'Invalid CV profile ID.' });
  try {
    const profiles = await getAllProfiles();
    const profile = profiles.find(p => p.id === profileId);
    if (!profile) return res.status(404).json({ error: 'Unknown CV profile.' });
    const { reviewPdf } = require('./pdfReview');
    const file = resolveResumePath(profile);
    if (!file || !fs.existsSync(file)) return res.status(404).json({ error: 'CV PDF not found.' });
    res.json(await reviewPdf(await fs.promises.readFile(file)));
  } catch { res.status(422).json({ error: 'The PDF could not be read. Review it manually.' }); }
});

app.put('/api/profiles/:id', async (req, res) => {
  const profileId = req.params.id;
  if (!isValidProfileId(profileId)) return res.status(400).json({ error: 'Invalid CV profile ID.' });
  try {
    const profiles = await getAllProfiles();
    const existing = profiles.find(p => p.id === profileId);
    if (!existing) return res.status(404).json({ error: 'Unknown CV profile.' });

    const input = req.body || {};
    const fields = ['name', 'phone', 'email', 'linkedin', 'projectExperience', 'experienceSummary'];
    if (fields.some(key => input[key] !== undefined && (typeof input[key] !== 'string' || input[key].length > 5000)) ||
        !Array.isArray(input.skills) || input.skills.some(s => typeof s !== 'string' || s.length > 80) || input.skills.length > 50) {
      return res.status(400).json({ error: 'Invalid profile details.' });
    }
    const nextProfileName = existing.isCustom && typeof input.profileName === 'string' && cleanText(input.profileName)
      ? cleanText(input.profileName).slice(0, 80)
      : existing.name;

    const profile = {
      ...existing.details,
      profileId,
      isCustom: Boolean(existing.isCustom),
      ...(existing.isCustom ? { profileName: nextProfileName } : {}),
      resumeFile: existing.resumeFile,
      displayName: existing.displayName,
      checksum: existing.checksum || undefined,
      sizeBytes: existing.sizeBytes || undefined,
      uploadedAt: existing.uploadedAt || undefined,
      previousVersions: existing.previousVersions || [],
      ...Object.fromEntries(fields.map(key => [key, cleanText(input[key])])),
      skills: [...new Set(input.skills.map(cleanText).filter(Boolean))],
      verifiedAt: input.verified === true ? new Date() : null
    };
    const saved = await db.saveCandidateProfile(profile);
    let recalculation;
    try { recalculation = await refreshSavedRankings(db); }
    catch { recalculation = { pending: true }; }
    res.json({ ...saved, recalculation });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/profiles/:id', async (req, res) => {
  const profileId = req.params.id;
  if (!isValidProfileId(profileId)) return res.status(400).json({ error: 'Invalid CV profile ID.' });
  try {
    if (PROFILES.some(p => p.id === profileId)) {
      return res.status(400).json({ error: 'Built-in CV profiles cannot be deleted. You can replace their PDF instead.' });
    }
    const profiles = await getAllProfiles();
    const existing = profiles.find(p => p.id === profileId);
    if (!existing) return res.status(404).json({ error: 'Unknown CV profile.' });

    const jobs = await db.getAllJobs();
    const inUse = jobs.some(j => j.selectedProfileId === profileId && (j.status === 'Email sent' || j.status === 'Scheduled' || j.sentAt));
    if (inUse) {
      return res.status(409).json({ error: 'This custom profile is linked to a sent or scheduled application and cannot be deleted.' });
    }

    await db.deleteCandidateProfile(profileId);
    let recalculation;
    try { recalculation = await refreshSavedRankings(db); }
    catch { recalculation = { pending: true }; }
    res.json({ ok: true, deletedId: profileId, recalculation });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/jobs', async (req, res) => {
  try {
    const refresh = await refreshSavedRankings(db);
    if (hasPaginationQuery(req.query)) {
      const result = await db.queryJobsPaginated(req.query);
      return res.json({
        items: result.items.map(job => {
          const pipeline = getPipeline(job);
          return { ...job, rankingRefreshPending: Boolean(refresh.pending), pipeline, pipelineAllowedStages: [pipeline.stage, ...TRANSITIONS[pipeline.stage]] };
        }),
        pagination: result.pagination
      });
    }
    const jobs = await db.getAllJobs();
    res.json(jobs.map(job => {
      const pipeline = getPipeline(job);
      return { ...job, rankingRefreshPending: Boolean(refresh.pending), pipeline, pipelineAllowedStages: [pipeline.stage, ...TRANSITIONS[pipeline.stage]] };
    }));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.patch('/api/jobs/:id/pipeline', async (req, res) => {
  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });
    const current = getPipeline(job);
    const pipeline = updatePipeline(job, req.body || {});
    if (pipeline.revision === current.revision) return res.json({ ...job, pipeline });
    const saved = await db.updateJobPipeline(job.id, pipeline, current.revision);
    if (!saved) return res.status(409).json({ error: 'Application changed. Refresh and try again.' });
    await db.logActivity({ entityType: 'job', entityId: job.id, action: 'pipeline_updated', details: { stage: pipeline.stage, revision: pipeline.revision }, performedBy: 'user' }).catch(err => console.error('Pipeline activity log failed:', err.message));
    res.json({ ...saved, pipeline });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.get('/api/scheduled', async (req, res) => {
  try {
    if (hasPaginationQuery(req.query)) {
      return res.json(await db.queryScheduledJobsPaginated(req.query));
    }
    const list = await db.getScheduledJobs();
    res.json(list);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/extract-job', (req, res) => {
  const parsed = parseJob(cleanText(req.body?.text), cleanText(req.body?.sourceText));
  const warnings = parsed.details.conflicts.map(key => `The page and pasted description disagree about ${key}. The pasted information was kept.`);
  const missing = [['title', parsed.title], ['company', parsed.company], ['recruiter email', parsed.email],
    ['location', parsed.location], ['experience', parsed.experience], ['technical skills', parsed.skills]]
    .filter(([, value]) => !value || (Array.isArray(value) && !value.length)).map(([label]) => label);
  if (missing.length) warnings.push(`Not specified: ${missing.join(', ')}.`);
  res.json({ parsed, warnings });
});

app.post('/api/extract-url', async (req, res) => {
  try {
    const rawUrl = cleanText(req.body?.url || req.body?.sourceUrl);
    const result = await extractJobFromUrl(rawUrl);
    return res.status(result.status === 'invalid_url' ? 400 : 200).json(result);
  } catch (err) {
    return res.status(500).json({
      ok: false,
      status: 'error',
      platform: 'unknown',
      originalSourceUrl: cleanText(req.body?.url || req.body?.sourceUrl),
      canonicalUrl: '',
      extractedAt: new Date().toISOString(),
      parsed: null,
      warnings: ['Unexpected error while extracting job URL. Paste the job description manually below.'],
      missingFields: [],
      error: err.message || 'Extraction error',
      fallbackRequired: true
    });
  }
});

app.post('/api/validate', async (req, res) => {
  const raw = cleanText(req.body?.text);
  const sourceUrl = cleanText(req.body?.sourceUrl);
  if (!isValidJobUrl(sourceUrl)) return res.status(400).json({ error: 'Enter a valid HTTP or HTTPS job URL.' });

  const parsed = parseJob(raw, cleanText(req.body?.sourceText));
  const validation = validateJobDescription(raw, sourceUrl, parsed);

  if (!validation.isValid) {
    return res.status(400).json({
      isValid: false,
      error: validation.error,
      checks: validation.checks,
      warnings: validation.warnings
    });
  }

  const ranking = await scoreProfiles(parsed);
  const isLinkedIn = u => /linkedin\.com/i.test(u);
  const canonicalForFp = isLinkedIn(sourceUrl) ? sourceUrl : (parsed.linkedinUrl || parsed.url || sourceUrl);
  const canonicalUrl = canonicalForFp ? normalizeJobUrl(canonicalForFp) : '';
  const allExisting = await db.getAllJobs();
  const duplicateCheck = evaluateDuplicate({
    sourceUrl: canonicalUrl,
    originalSourceUrl: sourceUrl,
    linkedinUrl: isLinkedIn(canonicalForFp) ? canonicalUrl : '',
    parsed,
    descriptionFingerprint: buildDescriptionFingerprint(parsed.raw || raw),
    recipient: parsed.email || ''
  }, allExisting, { normalizeJobUrl, linkedInJobIdentityUrl });

  if (duplicateCheck.classification === 'exact_duplicate') {
    validation.warnings.unshift(`Exact duplicate: ${duplicateCheck.reasons.join(' ')}`);
  } else if (duplicateCheck.classification === 'possible_duplicate') {
    validation.warnings.unshift(`Possible duplicate: ${duplicateCheck.reasons.join(' ')}`);
  }

  const bestProfile = ranking[0];
  const rawDraft = await buildEmail(parsed, bestProfile);
  const emailDraft = { subject: rawDraft.subject, body: rawDraft.body };

  res.json({
    isValid: true,
    error: null,
    warnings: validation.warnings,
    checks: validation.checks,
    parsed,
    ranking,
    recommendedProfile: bestProfile,
    emailDraft,
    isDuplicate: duplicateCheck.classification === 'exact_duplicate',
    isPossibleDuplicate: duplicateCheck.classification === 'possible_duplicate',
    duplicateCheck: {
      classification: duplicateCheck.classification,
      matchedJobId: duplicateCheck.matchedJobId,
      reasons: duplicateCheck.reasons,
      signals: duplicateCheck.signals
    },
    existingJobId: duplicateCheck.matchedJobId || null
  });
});

app.post('/api/analyze', async (req, res) => {
  const raw = cleanText(req.body?.text);
  if (!raw || raw.length < 10) {
    return res.status(400).json({ error: 'Please paste a job post with at least a few details.' });
  }
  try {
    const job = await analyzeAndSave(
      raw,
      cleanText(req.body?.source) || 'manual',
      cleanText(req.body?.sourceUrl),
      cleanText(req.body?.sourceText),
      {
        sourcePlatform: cleanText(req.body?.sourcePlatform),
        extractedAt: req.body?.extractedAt || null
      }
    );
    res.json(job);
  } catch (e) {
    res.status(400).json({ error: e.message || 'Failed to analyze job post.' });
  }
});

app.post('/api/jobs/:id/email', async (req, res) => {
  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });

    const targetProfileId = cleanText(req.body.profileId) || job.selectedProfileId;
    const profile = (await getAllProfiles()).find(p => p.id === targetProfileId);
    if (!profile) return res.status(400).json({ error: 'Unknown CV profile.' });

    const ranking = (job.ranking || []).find(p => p.id === profile.id) || { id: profile.id, matched: [] };
    const defaultEmail = await buildEmail(job.parsed, ranking);

    job.selectedProfileId = profile.id;
    job.selectedResumeFile = profile.resumeFile;
    const nextDraft = {
      subject: cleanText(req.body.subject) || defaultEmail.subject,
      body: typeof req.body.body === 'string' ? req.body.body : defaultEmail.body
    };
    // Preserve historical coverLetter if already stored on legacy records, without generating new ones
    if (job.emailDraft?.coverLetter) {
      nextDraft.coverLetter = job.emailDraft.coverLetter;
    }
    job.emailDraft = nextDraft;
    job.recipient = cleanText(req.body.to) || job.recipient || job.parsed?.email || '';

    const saved = await db.saveJob(job);
    res.json(saved);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Concurrency-safe opportunity duplicate guard for send & schedule
async function checkApplicationDuplicateGuard(job, reqBody = {}) {
  const allJobs = await db.getAllJobs();
  const activeOrSent = allJobs.filter(j => {
    const id = j.id || j.jobId;
    if (id === (job.id || job.jobId)) return false;
    return ['Email sent', 'Scheduled', 'Sending', 'Ambiguous'].includes(j.status) || Boolean(j.sentAt);
  });
  const candidate = {
    ...job,
    recipient: cleanText(reqBody.to) || job.recipient || job.parsed?.email || ''
  };
  const check = evaluateDuplicate(candidate, activeOrSent, {
    excludeJobId: job.id || job.jobId,
    normalizeJobUrl,
    linkedInJobIdentityUrl
  });
  if (check.classification === 'exact_duplicate') {
    return {
      blocked: true,
      status: 409,
      payload: {
        error: `Duplicate application blocked: ${check.reasons.join(' ')}`,
        duplicateType: 'exact_duplicate',
        matchedJobId: check.matchedJobId,
        reasons: check.reasons,
        signals: check.signals
      }
    };
  }
  if (check.classification === 'possible_duplicate' && !reqBody.confirmPossibleDuplicate) {
    return {
      blocked: true,
      status: 409,
      payload: {
        error: `Possible duplicate application detected: ${check.reasons.join(' ')}`,
        duplicateType: 'possible_duplicate',
        requiresConfirmation: true,
        matchedJobId: check.matchedJobId,
        reasons: check.reasons,
        signals: check.signals
      }
    };
  }
  return { blocked: false, check };
}

// Instant Send
app.post('/api/jobs/:id/send', rateLimitEmailSending, async (req, res) => {
  const lockKey = `send:${req.params.id}`;
  if (inFlightDuplicateKeys.has(lockKey)) {
    return res.status(409).json({ error: 'A send request for this application is already in progress.' });
  }
  inFlightDuplicateKeys.add(lockKey);
  let claimedJob = null;
  let previousStatus = '';
  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });

    const guard = await checkApplicationDuplicateGuard(job, req.body || {});
    if (guard.blocked) {
      return res.status(guard.status).json(guard.payload);
    }

    previousStatus = job.status || 'Draft';
    claimedJob = await db.claimJobForSend(job.id);
    if (!claimedJob) {
      return res.status(409).json({ error: 'A send request for this application is already in progress, sent, or awaiting reconciliation.' });
    }

    const result = await sendEmailForJob(claimedJob, req.body);
    res.json({
      ok: true,
      message: 'Email accepted by the SMTP provider. Inbox delivery is not confirmed.',
      messageId: result.info.messageId,
      job: result.job
    });
  } catch (e) {
    if (claimedJob) {
      try {
        const latestJob = await db.getJobById(claimedJob.id);
        if (latestJob && latestJob.status === 'Sending') {
          const attempts = await db.getEmailAttemptsForJob(claimedJob.id);
          const hasUnresolvedAttempt = Array.isArray(attempts) && attempts.some(
            a => a.status === 'in_flight' || a.status === 'ambiguous' || a.status === 'accepted_by_provider'
          );
          if (!hasUnresolvedAttempt) {
            latestJob.status = previousStatus;
            await db.saveJob(latestJob);
          }
        }
      } catch {
        // Keep Sending status to prevent accidental duplicate send on state error
      }
    }
    const statusCode = Number(e?.statusCode);
    if (statusCode >= 400 && statusCode < 500) {
      return res.status(statusCode).json({ error: e.message });
    }
    if (statusCode === 500 && e?.exposeMessage) {
      return res.status(500).json({ error: e.message });
    }
    console.error('Send endpoint error:', e?.message || e);
    res.status(500).json({ error: 'Internal server error while processing send request.' });
  } finally {
    inFlightDuplicateKeys.delete(lockKey);
  }
});

// Schedule Email for Later
app.post('/api/jobs/:id/schedule', async (req, res) => {
  const lockKey = `schedule:${req.params.id}`;
  if (inFlightDuplicateKeys.has(lockKey)) {
    return res.status(409).json({ error: 'A schedule request for this application is already in progress.' });
  }
  inFlightDuplicateKeys.add(lockKey);
  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });

    const guard = await checkApplicationDuplicateGuard(job, req.body || {});
    if (guard.blocked) {
      return res.status(guard.status).json(guard.payload);
    }

    const scheduledDate = parseScheduledAtUTC(req.body.scheduledAt);
    if (!scheduledDate) {
      return res.status(400).json({ error: 'Please provide a valid date and time.' });
    }
    if (scheduledDate <= new Date()) {
      return res.status(400).json({ error: 'Schedule time must be in the future.' });
    }

    const rawTo = cleanText(req.body.to || job.recipient || job.parsed?.email);
    if (!rawTo || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(rawTo)) {
      return res.status(400).json({ error: 'Please enter a valid HR email address to schedule.' });
    }

    const profileId = cleanText(req.body.profileId) || job.selectedProfileId;
    const allProfiles = await getAllProfiles();
    const profile = allProfiles.find(p => p.id === profileId) || allProfiles[0];

    const previousStatus = job.status || 'Draft';
    const nextEmailDraft = {
      ...job.emailDraft,
      subject: cleanText(req.body.subject) || job.emailDraft?.subject,
      body: typeof req.body.body === 'string' ? req.body.body : job.emailDraft?.body
    };
    const updated = await db.claimJobForSchedule(job.id, {
      scheduledAt: scheduledDate.toISOString(),
      scheduledAtIST: toISTString(scheduledDate),
      recipient: rawTo,
      selectedProfileId: profile.id,
      selectedResumeFile: profile.resumeFile,
      emailDraft: nextEmailDraft,
      schedulePreviousStatus: previousStatus
    });
    if (!updated) {
      return res.status(409).json({
        error: 'This job is already scheduled, sending, sent, or awaiting reconciliation.'
      });
    }

    // Create durable ScheduledEvent in Outbox
    const eventId = makeId();
    try {
      await db.createScheduledEvent({
        eventId,
        jobId: job.id,
        scheduledAt: scheduledDate,
        status: 'pending',
        payload: {
          recipient: rawTo,
          profileId: profile.id,
          subject: nextEmailDraft.subject,
          body: nextEmailDraft.body
        }
      });
      await db.confirmScheduleReservation(job.id);
    } catch (eventErr) {
      // Revert job status if we could not create the active ScheduledEvent
      const latest = await db.getJobById(job.id);
      if (latest && latest.status === 'Scheduled') {
        latest.status = previousStatus;
        latest.scheduledAt = null;
        latest.scheduledAtIST = '';
        latest.scheduleReservationExpiresAt = null;
        latest.schedulePreviousStatus = '';
        await db.saveJob(latest).catch(() => {});
      }
      if (eventErr && eventErr.code === 11000) {
        return res.status(409).json({ error: 'An active scheduled event already exists for this job.' });
      }
      throw eventErr;
    }

    // Log Activity for Audit Trail
    await db.logActivity({
      entityType: 'job',
      entityId: job.id,
      action: 'scheduled',
      details: { eventId, scheduledAtIST: toISTString(scheduledDate), recipient: rawTo },
      performedBy: 'user'
    });

    res.json({
      ok: true,
      message: `Email scheduled for ${toISTString(scheduledDate)} IST`,
      scheduledAtIST: toISTString(scheduledDate),
      eventId,
      job: updated
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    inFlightDuplicateKeys.delete(lockKey);
  }
});

// Cancel Scheduled Email
app.post('/api/jobs/:id/cancel-schedule', async (req, res) => {
  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });

    const cancelled = await db.cancelPendingScheduledEvents(job.id);
    if (!cancelled.modifiedCount) return res.status(409).json({ error: 'Scheduled email is already claimed or no longer pending.' });
    const previousSchedule = job.scheduledAt;
    job.status = 'Saved';
    job.scheduledAt = null;

    const updated = await db.saveJob(job);
    await db.logActivity({
      entityType: 'job',
      entityId: job.id,
      action: 'cancelled',
      details: { previousSchedule },
      performedBy: 'user'
    });

    res.json({ ok: true, message: 'Scheduled email cancelled.', job: updated });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/applications', async (req, res) => {
  try {
    if (hasPaginationQuery(req.query)) {
      return res.json(await db.queryApplicationsPaginated(req.query));
    }
    const apps = await db.getAllApplications();
    res.json(apps);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/jobs/:id/status', async (req, res) => {
  const allowed = ['Needs review', 'Saved', 'Scheduled', 'Applied manually', 'Interview', 'Rejected', 'Not relevant'];
  if (!allowed.includes(req.body.status)) {
    return res.status(400).json({ error: 'Invalid status value.' });
  }

  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });
    job.status = req.body.status;
    if (req.body.status !== 'Scheduled') {
      job.scheduledAt = null;
      await db.cancelPendingScheduledEvents(job.id);
    }
    const updated = await db.saveJob(job);
    res.json(updated);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Edit / Update Job Details
app.put('/api/jobs/:id', async (req, res) => {
  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });

    const b = req.body || {};
    job.parsed = job.parsed || {};

    if (b.title !== undefined) {
      job.parsed.title = cleanText(b.title);
      job.parsed.titleManuallyEdited = true;
      job.parsed.details = { ...(job.parsed.details || {}), titleManuallyEdited: true, titleConfidence: 'manual' };
    }
    if (b.company !== undefined) job.parsed.company = cleanText(b.company);
    if (b.location !== undefined) job.parsed.location = cleanText(b.location);
    if (b.experience !== undefined) job.parsed.experience = cleanText(b.experience);
    if (b.salary !== undefined) job.parsed.salary = cleanText(b.salary);
    if (b.email !== undefined) {
      job.parsed.email = cleanText(b.email);
      job.recipient = cleanText(b.email) || job.recipient;
    }
    if (b.recipient !== undefined) job.recipient = cleanText(b.recipient);
    if (b.url !== undefined) {
      const newUrl = cleanText(b.url);
      if (!isValidJobUrl(newUrl)) return res.status(400).json({ error: 'Enter a valid HTTP or HTTPS job URL.' });
      job.originalSourceUrl = newUrl;
      const canonicalNewUrl = /linkedin\.com/i.test(newUrl) ? normalizeJobUrl(newUrl) : newUrl;
      job.parsed.url = canonicalNewUrl;
      // If this looks like a LinkedIn URL, also store it as the canonical LinkedIn URL
      if (/linkedin\.com/i.test(newUrl)) {
        job.linkedinUrl = canonicalNewUrl;
        job.sourceUrl = canonicalNewUrl;
      } else if (!job.linkedinUrl) {
        // Only update sourceUrl if no LinkedIn URL was stored
        job.sourceUrl = newUrl || job.sourceUrl;
      }
    }
    if (Array.isArray(b.skills)) job.parsed.skills = b.skills;
    if (b.status !== undefined) job.status = b.status;

    // Re-score based on updated title/skills/experience
    const newRanking = await scoreProfiles(job.parsed);
    job.ranking = newRanking;

    // Refresh active profile & email draft with role-specific template
    const chosenProfile = newRanking.find(p => p.id === job.selectedProfileId) || newRanking[0];
    job.selectedProfileId = chosenProfile.id;
    job.selectedResumeFile = chosenProfile.resumeFile;
    if (!job.emailDraft?.subject && !job.emailDraft?.body) job.emailDraft = await buildEmail(job.parsed, chosenProfile);

    // Update fingerprint — use LinkedIn URL as canonical when available
    const canonicalUrl = job.linkedinUrl || job.parsed.url || job.sourceUrl || '';
    const newFp = buildJobFingerprint(job.parsed, canonicalUrl);
    if (newFp) job.fingerprint = newFp;
    else delete job.fingerprint;

    const saved = await db.saveJob(job);
    res.json(saved);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Delete Job from MongoDB / local storage (Blocked for sent applications)
app.delete('/api/jobs/:id', async (req, res) => {
  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });

    // Enforce Rule 6: Sent applications cannot be deleted from the pipeline
    if (job.status === 'Email sent' || job.sentAt) {
      return res.status(400).json({ error: 'Sent applications cannot be deleted from the job pipeline.' });
    }

    await db.deleteJob(req.params.id);
    res.json({ ok: true, message: 'Job deleted successfully.', deletedId: req.params.id });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// External Cron Dispatch Trigger (For Vercel Cron or external pingers to reliably dispatch scheduled emails)
app.all(['/api/scheduler/dispatch-due', '/api/cron/dispatch-due'], async (req, res) => {
  try {
    if (!['GET', 'POST'].includes(req.method)) {
      return res.status(405).json({ error: 'Method not allowed. Use GET or POST.' });
    }

    const cronSecret = (process.env.CRON_SECRET || '').trim();
    if (!cronSecret) {
      logSchedulerEvent('error', 'cron_config', { error: 'CRON_SECRET is missing or empty.' });
      return res.status(500).json({ error: 'Server misconfiguration: CRON_SECRET is required.' });
    }
    if (!verifyCronSecret(req)) {
      logSchedulerEvent('warn', 'cron_auth_rejected', { error: 'Invalid or missing CRON_SECRET Bearer token.' });
      return res.status(401).json({ error: 'Unauthorized cron dispatch request. Valid CRON_SECRET Bearer token required.' });
    }

    const summary = await dispatchDueScheduledJobs();
    const now = new Date();
    res.json({ ok: true, timestamp: now.toISOString(), timestampIST: toISTString(now), ...summary });
  } catch (err) {
    logSchedulerEvent('error', 'cron_dispatch', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// Read-Only Scheduler Watchdog & Operational Metrics Endpoint
app.get('/api/scheduler/watchdog', async (req, res) => {
  try {
    const now = new Date();
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);

    // 1. Gather pipeline job metrics without mutating state
    const allJobs = await db.getAllJobs();
    const scheduled = allJobs.filter(j => j.status === 'Scheduled');
    const overdue = scheduled.filter(j => j.scheduledAt && new Date(j.scheduledAt) <= fiveMinutesAgo);
    const stuckSending = allJobs.filter(j => j.status === 'Sending');
    const ambiguous = allJobs.filter(j => j.status === 'Ambiguous');
    const failed = allJobs.filter(j => j.status === 'Schedule failed');

    // 2. Gather ScheduledEvent & EmailAttempt counts (read-only)
    const eventCounts = await db.getWatchdogCounts();

    // 3. System health records
    const healthRecords = await db.getSystemHealth();
    const schedulerRecord = healthRecords.find(h => h.component === 'scheduler');

    const status = (
      overdue.length === 0 &&
      eventCounts.overdueEventCount === 0 &&
      ambiguous.length === 0 &&
      eventCounts.ambiguousAttemptCount === 0 &&
      stuckSending.length === 0
    ) ? 'healthy' : 'attention_required';

    res.json({
      ok: true,
      status,
      timestamp: now.toISOString(),
      timestampIST: toISTString(now),
      database: {
        connected: db.isConnected(),
        initialized: db.isInitialized(),
        storageMode: db.getStorageMode()
      },
      metrics: {
        scheduledCount: scheduled.length,
        overdueCount: overdue.length,
        stuckSendingCount: stuckSending.length,
        ambiguousCount: ambiguous.length,
        failedCount: failed.length,
        scheduledEventCount: eventCounts.scheduledEventCount,
        overdueEventCount: eventCounts.overdueEventCount,
        ambiguousAttemptCount: eventCounts.ambiguousAttemptCount,
        failedEventCount: eventCounts.failedEventCount,
        oldestUnprocessedEvent: eventCounts.oldestUnprocessedEvent,
        dbConnected: db.isConnected(),
        dbInitialized: db.isInitialized()
      },
      lastHeartbeat: schedulerRecord ? schedulerRecord.lastHeartbeat : null,
      overdueJobs: overdue.map(j => ({ id: j.id, title: j.parsed?.title, scheduledAt: j.scheduledAt })),
      ambiguousJobs: ambiguous.map(j => ({ id: j.id, title: j.parsed?.title, failureReason: j.failureReason })),
      stuckSendingJobs: stuckSending.map(j => ({ id: j.id, title: j.parsed?.title, updatedAt: j.updatedAt }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Dedicated Reconcile Endpoint (Mutation with Audit Trail)
app.post('/api/scheduler/reconcile', async (req, res) => {
  try {
    const { jobId, action, notes, messageId } = req.body || {};
    if (!jobId || !action) {
      return res.status(400).json({ error: 'Missing required parameters: jobId and action are required.' });
    }

    const job = await db.getJobById(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found.' });

    const allowedActions = ['confirm_delivered', 'retry_schedule', 'mark_cancelled'];
    if (!allowedActions.includes(action)) {
      return res.status(400).json({ error: `Invalid action. Must be one of: ${allowedActions.join(', ')}` });
    }

    let previousStatus = job.status;

    if (action === 'confirm_delivered') {
      job.status = 'Email sent';
      job.sentAt = new Date().toISOString();
      job.messageId = cleanText(messageId) || job.messageId || 'manually-verified';
      job.failureReason = '';
      job.scheduledAt = null;

      await db.saveJob(job);
      await db.completeScheduledEvent(job.id, 'processed');

      const appRecord = {
        appId: makeId(),
        jobId: job.id,
        company: job.parsed?.company || 'Not specified',
        title: job.parsed?.title || 'Not specified',
        recipient: job.recipient,
        profileId: job.selectedProfileId,
        status: 'Email sent',
        sentAt: job.sentAt,
        messageId: job.messageId
      };
      await db.addApplication(appRecord);

      await db.logActivity({
        entityType: 'job',
        entityId: job.id,
        action: 'reconciled_confirmed_delivered',
        details: { previousStatus, notes, messageId: job.messageId },
        performedBy: 'user'
      });

      return res.json({ ok: true, message: 'Application confirmed as delivered.', job });
    }

    if (action === 'retry_schedule') {
      const newScheduledDate = new Date(Date.now() + 60 * 1000); // 1 minute from now
      job.status = 'Scheduled';
      job.scheduledAt = newScheduledDate.toISOString();
      job.failureReason = '';

      await db.saveJob(job);
      await db.createScheduledEvent({
        eventId: makeId(),
        jobId: job.id,
        scheduledAt: newScheduledDate,
        status: 'pending',
        payload: { recipient: job.recipient, retryAfterReconciliation: true }
      });

      await db.logActivity({
        entityType: 'job',
        entityId: job.id,
        action: 'reconciled_retry_scheduled',
        details: { previousStatus, notes, scheduledAt: newScheduledDate },
        performedBy: 'user'
      });

      return res.json({ ok: true, message: 'Application scheduled for re-dispatch.', job });
    }

    if (action === 'mark_cancelled') {
      job.status = 'Saved';
      job.scheduledAt = null;
      job.failureReason = '';

      await db.saveJob(job);
      await db.cancelScheduledEventsForJob(job.id);

      await db.logActivity({
        entityType: 'job',
        entityId: job.id,
        action: 'reconciled_cancelled',
        details: { previousStatus, notes },
        performedBy: 'user'
      });

      return res.json({ ok: true, message: 'Application cancelled and reverted to Saved.', job });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Activity Logs Endpoint (Audit Trail)
app.get('/api/activity-logs', async (req, res) => {
  try {
    const entityId = req.query.entityId || null;
    const limit = parseInt(req.query.limit, 10) || 50;
    const logs = await db.getActivityLogs(entityId, limit);
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Dynamic Role-Specific Email Generator for Chosen Profile
app.post('/api/jobs/:id/generate-email', async (req, res) => {
  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });

    const targetProfileId = cleanText(req.body.profileId) || job.selectedProfileId;
    const allProfiles = await getAllProfiles();
    const profile = allProfiles.find(p => p.id === targetProfileId) || allProfiles[0];
    const rankingProfile = (job.ranking || []).find(r => r.id === profile.id) || {
      id: profile.id,
      breakdown: { requiredSkills: { matched: [] }, preferredSkills: { matched: [] } }
    };

    const email = await buildEmail(job.parsed, rankingProfile);
    res.json({
      profileId: profile.id,
      profileName: profile.name,
      resumeFile: profile.resumeFile,
      displayName: profile.displayName,
      subject: email.subject,
      body: email.body
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Telegram Long Polling
let telegramRunning = false;
async function telegramLoop() {
  if (telegramRunning || !process.env.TELEGRAM_BOT_TOKEN) return;
  telegramRunning = true;

  let offset = await db.getTelegramOffset();
  let backoffMs = 2000;

  console.log('Telegram collection loop active.');

  while (telegramRunning) {
    try {
      const url = `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/getUpdates?timeout=25&offset=${offset}&allowed_updates=${encodeURIComponent(JSON.stringify(['channel_post']))}`;
      const response = await fetch(url);
      const payload = await response.json();

      if (!payload.ok) {
        console.error('Telegram polling error:', payload.description);
        await new Promise(r => setTimeout(r, backoffMs));
        backoffMs = Math.min(backoffMs * 2, 60000);
        continue;
      }

      backoffMs = 2000;

      for (const update of payload.result || []) {
        offset = update.update_id + 1;
        const post = update.channel_post;

        if (post) {
          const username = (post.chat?.username || '').toLowerCase();
          const expected = (process.env.TELEGRAM_CHANNEL_USERNAME || 'merntech').replace(/^@/, '').toLowerCase();
          const text = post.text || post.caption || '';

          if ((!username || username === expected) && text.trim().length >= 10) {
            const link = username ? `https://t.me/${username}/${post.message_id}` : '';
            const saved = await analyzeAndSave(text, 'telegram', link);
            console.log('Processed Telegram job:', saved.parsed?.title || '(title not detected)');
          }
        }

        await db.setTelegramOffset(offset);
      }
    } catch (e) {
      console.error('Telegram network error:', e.message);
      await new Promise(r => setTimeout(r, backoffMs));
      backoffMs = Math.min(backoffMs * 2, 60000);
    }
  }
}

// Graceful Process Termination
process.on('SIGINT', () => {
  console.log('Gracefully shutting down Job Assistant...');
  telegramRunning = false;
  process.exit(0);
});

process.on('SIGTERM', () => {
  telegramRunning = false;
  process.exit(0);
});

// Export the Express app so Vercel can handle incoming requests as a serverless function.
module.exports = app;
module.exports.setSmtpTransportForTests = transport => {
  smtpTransportFactory = () => transport;
  smtpTransportFactory.__testTransport = true;
};
module.exports.resetSmtpTransport = () => {
  smtpTransportFactory = options => nodemailer.createTransport(options);
};
module.exports.dispatchDueScheduledJobs = dispatchDueScheduledJobs;
module.exports.sendEmailForJob = sendEmailForJob;
module.exports.startEmailScheduler = startEmailScheduler;
module.exports.isSchedulerDisabled = isSchedulerDisabled;
module.exports.normalizeJobUrl = normalizeJobUrl;
module.exports.buildJobFingerprint = buildJobFingerprint;
module.exports.analyzeAndSave = analyzeAndSave;
module.exports.evaluateDuplicate = evaluateDuplicate;
module.exports.buildDescriptionFingerprint = buildDescriptionFingerprint;
module.exports.extractJobFromUrl = extractJobFromUrl;

function validateProductionConfig() {
  if (process.env.NODE_ENV !== 'production') return;
  const missing = [];
  if (!(process.env.MONGODB_URI || '').trim()) missing.push('MONGODB_URI');
  if (!(process.env.CRON_SECRET || '').trim()) missing.push('CRON_SECRET');
  if (!(process.env.APP_API_KEY || '').trim()) missing.push('APP_API_KEY');
  if (!(process.env.ADMIN_USERNAME || '').trim()) missing.push('ADMIN_USERNAME');
  if (!(process.env.ADMIN_PASSWORD_HASH || '').trim()) missing.push('ADMIN_PASSWORD_HASH');
  if (missing.length > 0) {
    throw new Error(`PRODUCTION_CONFIG_ERROR: Missing mandatory environment variables: ${missing.join(', ')}`);
  }
}

// Run the persistent server and background workers locally only.
// Vercel imports this module without running it as main — so workers won't start there.
if (require.main === module) {
  async function startServer() {
    validateProductionConfig();
    await ensureDatabase();
    startEmailScheduler();

    app.listen(PORT, () => {
      console.log(`Job Assistant running at http://localhost:${PORT}`);
      if (process.env.TELEGRAM_BOT_TOKEN) {
        telegramLoop();
      }
    });
  }

  startServer().catch((err) => {
    console.error('Failed to start Job Assistant:', err.message);
    process.exit(1);
  });
}
