require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const nodemailer = require('nodemailer');
const { initDatabase, db } = require('./db');

const ROOT = __dirname;
const RESUMES_DIR = path.resolve(ROOT, 'resumes');
const PORT = Number(process.env.PORT || 3000);

function cleanText(s = '') {
  return String(s || '').replace(/\r/g, '').trim();
}

function loadEnvironment() {
  require('dotenv').config({ override: true });
  if (!process.env.GMAIL_USER) {
    const examplePath = path.resolve(ROOT, '.env.example');
    if (fs.existsSync(examplePath)) {
      require('dotenv').config({ path: examplePath, override: true });
    }
  }
}
loadEnvironment();

const app = express();

// Security: HTTP Response Headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self';"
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

// Security: Optional API Key Protection
function requireAuth(req, res, next) {
  const apiKey = (process.env.APP_API_KEY || '').trim();
  if (!apiKey) return next();
  const providedKey = req.headers['x-api-key'] || req.query.api_key;
  if (!providedKey || providedKey !== apiKey) {
    return res.status(401).json({ error: 'Unauthorized: Valid API key required in X-API-Key header.' });
  }
  next();
}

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

// Whitelisted CV Profiles
const PROFILES = [
  {
    id: 'react',
    name: 'React Developer',
    resumeFile: 'Lokesh_Khankari_React_js_Developer.pdf',
    displayName: 'Lokesh_Khankari_React_js_Developer.pdf',
    keywords: ['react', 'react.js', 'reactjs', 'next.js', 'nextjs', 'react flow', 'redux', 'frontend', 'front-end', 'vite', 'typescript', 'ui development']
  },
  {
    id: 'nodejs',
    name: 'Node.js Developer',
    resumeFile: 'Lokesh_Khankari_Node_js_Developer.pdf',
    displayName: 'Lokesh_Khankari_Node_js_Developer.pdf',
    keywords: ['node.js', 'nodejs', 'node js', 'express', 'express.js', 'mongodb', 'mongoose', 'backend', 'back-end', 'rest api', 'rest apis', 'aws', 'jwt', 'api development', 'api optimization']
  },
  {
    id: 'angular',
    name: 'Angular Developer',
    resumeFile: 'Lokesh_Khankari_Angular_Developer.pdf',
    displayName: 'Lokesh_Khankari_Angular_Developer.pdf',
    keywords: ['angular', 'rxjs', 'signals', 'angular signals', 'primeng', 'standalone components', 'route guards', 'lazy loading', 'typescript', 'angular services']
  },
  {
    id: 'fullstack',
    name: 'Full Stack Developer',
    resumeFile: 'Lokesh_Khankari.pdf',
    displayName: 'Lokesh_Khankari.pdf',
    keywords: ['full stack', 'fullstack', 'mern', 'mean', 'react', 'angular', 'node.js', 'nodejs', 'express', 'mongodb', 'aws', 'rest api', 'typescript']
  }
];

function resolveResumePath(profile) {
  if (!profile) return null;
  const candidates = [
    profile.resumeFile,
    `${profile.id}.pdf`,
    profile.displayName,
    'Lokesh_Khankari.pdf'
  ];

  for (const filename of candidates) {
    if (!filename) continue;
    const resolved = path.resolve(RESUMES_DIR, filename);
    if (resolved.startsWith(RESUMES_DIR) && fs.existsSync(resolved)) {
      return resolved;
    }
  }

  try {
    const files = fs.readdirSync(RESUMES_DIR);
    const match = files.find(f => f.toLowerCase().includes(profile.id) && f.endsWith('.pdf'));
    if (match) {
      const resolved = path.resolve(RESUMES_DIR, match);
      if (resolved.startsWith(RESUMES_DIR) && fs.existsSync(resolved)) {
        return resolved;
      }
    }
  } catch {}

  return null;
}

function firstMatch(text, regex) {
  const m = text.match(regex);
  return m && m[1] ? cleanText(m[1]) : '';
}

function sanitizeJobTitle(rawTitle, fullText) {
  let t = rawTitle || '';
  if (!t) {
    t = (fullText.split('\n').find(l => /developer|engineer|programmer|intern|freelance|full\s*stack|frontend|backend/i.test(l)) || '');
  }
  return t
    .replace(/^[^\w\s]+/u, '')
    .replace(/^(?:hiring|we are hiring|urgent hiring|opening for|urgent requirement|looking for|role|position|vacancy for)\s*[:\-–|]?\s*/i, '')
    .trim()
    .slice(0, 100);
}

function sanitizeLocation(loc = '') {
  return loc.replace(/^s\s*[:\-–]\s*/i, '').replace(/[|•].*$/, '').trim();
}

function parseJob(raw) {
  const text = cleanText(raw);

  const rawTitle = firstMatch(text, /(?:hiring|looking for|opening for|vacancy(?: for)?|role|position|job title)\s*[:\-–|]?\s*([^\n!|•]{3,90})/i);
  const title = sanitizeJobTitle(rawTitle, text);

  const rawCompany = firstMatch(text, /(?:🏢|company|organization|organisation|client)\s*[:\-–]?\s*([^\n|•]+)/i);
  const company = rawCompany.replace(/^[^\w\s]+/u, '').trim();

  const rawLoc = firstMatch(text, /(?:📍|locations?|based in|work location)\s*[:\-–]?\s*([^\n|•]+)/i);
  const location = sanitizeLocation(rawLoc);

  const experience = firstMatch(text, /(?:💼|experience|exp)\s*[:\-–]?\s*([^\n|•]+)/i).replace(/^[^\w\s]+/u, '').trim();
  const salary = firstMatch(text, /(?:💰|salary|ctc|budget|pay)\s*[:\-–]?\s*([^\n|•]+)/i).replace(/^[^\w\s]+/u, '').trim();

  const email = firstMatch(text, /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
  const url = (text.match(/https?:\/\/[^\s)\]>]+/i) || [''])[0].replace(/[.,]+$/, '');

  const skillLine = firstMatch(text, /(?:required skills|skills|required tech(?:nologies)?|tech stack|stack)\s*[:\-–]?\s*([^\n]+)/i);
  const commonSkills = [
    'Node.js', 'Express', 'MongoDB', 'REST APIs', 'AWS', 'React', 'Angular',
    'TypeScript', 'Next.js', 'JavaScript', 'Python', 'MySQL', 'PostgreSQL',
    'Docker', 'Kubernetes', 'Redis', 'GraphQL', 'Java', 'Spring Boot', 'HTML', 'CSS', 'RxJS', 'PrimeNG', 'Redux'
  ];
  const skillSource = (skillLine + '\n' + text).toLowerCase();
  const skills = commonSkills.filter(s => skillSource.includes(s.toLowerCase()));

  return { title, company, location, experience, salary, email, url, skills, raw: text };
}

function scoreProfiles(job) {
  const text = `${job.title} ${job.raw} ${(job.skills || []).join(' ')}`.toLowerCase();
  return PROFILES.map(p => {
    const matched = p.keywords.filter(k => text.includes(k.toLowerCase()));
    let score = Math.round((matched.length / Math.max(p.keywords.length * 0.36, 4)) * 100);

    if (p.id === 'react' && /react developer|frontend|front-end/i.test(job.title)) score += 18;
    if (p.id === 'nodejs' && /node|backend|back-end|api developer/i.test(job.title)) score += 18;
    if (p.id === 'angular' && /angular/i.test(job.title)) score += 22;
    if (p.id === 'fullstack' && /full.?stack|mern|mean/i.test(job.title)) score += 22;

    score = Math.min(99, score);
    return {
      id: p.id,
      name: p.name,
      resumeFile: p.resumeFile,
      displayName: p.displayName,
      score,
      matched: [...new Set(matched)]
    };
  }).sort((a, b) => b.score - a.score);
}

function buildEmail(job, profile, userName) {
  const applicant = userName || cleanText(process.env.USER_FULL_NAME) || 'Applicant';
  const company = job.company ? ` at ${job.company}` : '';
  const role = job.title || 'the advertised position';
  const matched = profile.matched || [];
  const skillSentence = matched.length
    ? `My background includes work with ${matched.slice(0, 6).join(', ')}, which aligns with several of the requirements listed for this role.`
    : `My experience in full-stack web application development aligns with the general requirements of this role.`;

  const subject = `Application for ${role} – ${applicant}`;
  const body = `Dear Hiring Team,\n\nI am writing to express my interest in the ${role} position${company}.\n\nI am a software developer with professional experience building and maintaining production web applications. ${skillSentence} I would welcome the opportunity to discuss how my skills and experience could contribute to your team.\n\nPlease find my resume attached for your consideration. Thank you for your time.\n\nRegards,\n${applicant}`;

  return { subject, body };
}

function makeId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function analyzeAndSave(raw, source = 'manual', sourceUrl = '') {
  const parsed = parseJob(raw);
  const ranking = scoreProfiles(parsed);
  const chosen = ranking[0];
  const profile = PROFILES.find(p => p.id === chosen.id) || PROFILES[0];
  const email = buildEmail({ ...parsed, raw }, chosen);

  const fingerprint = `${(parsed.title || '').toLowerCase()}|${(parsed.company || '').toLowerCase()}|${(parsed.url || sourceUrl).toLowerCase()}`;

  const existing = await db.findExistingJob(fingerprint);
  if (existing) return { ...existing, duplicate: true };

  const job = {
    id: makeId(),
    jobId: makeId(),
    createdAt: new Date().toISOString(),
    source,
    sourceUrl: sourceUrl || parsed.url || '',
    parsed,
    ranking,
    selectedProfileId: profile.id,
    selectedResumeFile: profile.resumeFile,
    emailDraft: email,
    recipient: parsed.email || '',
    status: 'Needs review',
    fingerprint
  };

  return await db.saveJob(job);
}

// Core Email Sender Function (used by both instant send and scheduled queue)
async function sendEmailForJob(job, customData = {}) {
  loadEnvironment();
  const applicantName = cleanText(process.env.USER_FULL_NAME) || 'Applicant';
  const gmailUser = cleanText(process.env.GMAIL_USER);
  const gmailPass = cleanText(process.env.GMAIL_APP_PASSWORD);

  if (!gmailUser || !gmailPass) {
    throw new Error('Gmail is not configured yet. Set GMAIL_USER and GMAIL_APP_PASSWORD in .env.');
  }

  const rawTo = cleanText(customData.to || job.recipient || job.parsed?.email);
  const rawSubject = cleanText(customData.subject || job.emailDraft?.subject).replace(/[\r\n]+/g, ' ');
  const rawBody = typeof customData.body === 'string' ? customData.body : job.emailDraft?.body;
  const targetProfileId = customData.profileId || job.selectedProfileId;

  const emailRegex = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
  if (!rawTo || !emailRegex.test(rawTo) || /[\r\n]/.test(rawTo)) {
    throw new Error('Invalid HR/recruiter email address.');
  }
  if (!rawSubject || !rawBody) {
    throw new Error('Email subject and body are required.');
  }

  const profile = PROFILES.find(p => p.id === targetProfileId) || PROFILES.find(p => p.id === 'fullstack');
  const safeResumePath = resolveResumePath(profile);

  if (!safeResumePath || !safeResumePath.startsWith(RESUMES_DIR) || !fs.existsSync(safeResumePath)) {
    throw new Error('Selected CV PDF was not found in resumes folder.');
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: gmailUser,
      pass: gmailPass.replace(/\s/g, '')
    }
  });

  const info = await transporter.sendMail({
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

  job.status = 'Email sent';
  job.sentAt = new Date().toISOString();
  job.recipient = rawTo;
  job.emailDraft = { subject: rawSubject, body: rawBody };
  job.messageId = info.messageId;
  job.scheduledAt = null;

  await db.saveJob(job);

  const applicationRecord = {
    appId: makeId(),
    jobId: job.id,
    company: job.parsed?.company || 'Not specified',
    title: job.parsed?.title || 'Not specified',
    recipient: rawTo,
    profileId: profile.id,
    status: 'Email sent',
    sentAt: new Date().toISOString(),
    messageId: info.messageId
  };

  await db.addApplication(applicationRecord);
  return { info, job, applicationRecord };
}

// Background Email Scheduler Worker (Runs every 20 seconds)
let schedulerRunning = false;
function startEmailScheduler() {
  if (schedulerRunning) return;
  schedulerRunning = true;

  console.log('⏰ Background email scheduler initialized.');

  setInterval(async () => {
    try {
      const dueJobs = await db.getDueScheduledJobs();
      if (dueJobs && dueJobs.length > 0) {
        console.log(`⏰ Found ${dueJobs.length} scheduled email(s) ready for dispatch...`);
        for (const job of dueJobs) {
          try {
            console.log(`🚀 Dispatching scheduled email to ${job.recipient} for ${job.parsed?.title}...`);
            await sendEmailForJob(job);
            console.log(`✅ Successfully sent scheduled email to ${job.recipient}`);
          } catch (sendErr) {
            console.error(`❌ Failed to send scheduled email for job ${job.id}:`, sendErr.message);
            job.status = 'Schedule failed';
            await db.saveJob(job);
          }
        }
      }
    } catch (err) {
      console.error('Scheduler tick error:', err.message);
    }
  }, 20000);
}

// API Routes
app.get('/api/health', (_req, res) => {
  loadEnvironment();
  const applicantName = cleanText(process.env.USER_FULL_NAME) || 'Applicant';
  res.json({
    ok: true,
    applicantName,
    authRequired: Boolean(process.env.APP_API_KEY),
    telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    gmailConfigured: Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD),
    mongoConfigured: Boolean(process.env.MONGODB_URI),
    mongoConnected: db.isConnected(),
    mongoError: db.getConnectionError()
  });
});

app.get('/api/profiles', (_req, res) => {
  res.json(PROFILES.map(p => ({
    id: p.id,
    name: p.name,
    displayName: p.displayName
  })));
});

app.get('/api/jobs', async (_req, res) => {
  try {
    const jobs = await db.getAllJobs();
    res.json(jobs);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/scheduled', async (_req, res) => {
  try {
    const list = await db.getScheduledJobs();
    res.json(list);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/analyze', requireAuth, async (req, res) => {
  const raw = cleanText(req.body?.text);
  if (raw.length < 10) {
    return res.status(400).json({ error: 'Please paste a job post with at least a few details.' });
  }
  try {
    const job = await analyzeAndSave(raw, 'manual', cleanText(req.body?.sourceUrl));
    res.json(job);
  } catch (e) {
    res.status(500).json({ error: e.message || 'Failed to analyze job post.' });
  }
});

app.post('/api/jobs/:id/email', requireAuth, async (req, res) => {
  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });

    const targetProfileId = cleanText(req.body.profileId) || job.selectedProfileId;
    const profile = PROFILES.find(p => p.id === targetProfileId);
    if (!profile) return res.status(400).json({ error: 'Unknown CV profile.' });

    const ranking = (job.ranking || []).find(p => p.id === profile.id) || { matched: [] };
    const defaultEmail = buildEmail(job.parsed, ranking);

    job.selectedProfileId = profile.id;
    job.selectedResumeFile = profile.resumeFile;
    job.emailDraft = {
      subject: cleanText(req.body.subject) || defaultEmail.subject,
      body: typeof req.body.body === 'string' ? req.body.body : defaultEmail.body
    };
    job.recipient = cleanText(req.body.to) || job.recipient || job.parsed?.email || '';

    const saved = await db.saveJob(job);
    res.json(saved);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Instant Send
app.post('/api/jobs/:id/send', requireAuth, rateLimitEmailSending, async (req, res) => {
  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });

    const result = await sendEmailForJob(job, req.body);
    res.json({
      ok: true,
      message: 'Email sent successfully via Gmail.',
      messageId: result.info.messageId,
      job: result.job
    });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Schedule Email for Later
app.post('/api/jobs/:id/schedule', requireAuth, async (req, res) => {
  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });

    const scheduledDate = new Date(req.body.scheduledAt);
    if (isNaN(scheduledDate.getTime())) {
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
    const profile = PROFILES.find(p => p.id === profileId) || PROFILES[0];

    job.status = 'Scheduled';
    job.scheduledAt = scheduledDate.toISOString();
    job.recipient = rawTo;
    job.selectedProfileId = profile.id;
    job.selectedResumeFile = profile.resumeFile;
    job.emailDraft = {
      subject: cleanText(req.body.subject) || job.emailDraft?.subject,
      body: typeof req.body.body === 'string' ? req.body.body : job.emailDraft?.body
    };

    const updated = await db.saveJob(job);
    res.json({
      ok: true,
      message: `Email scheduled for ${scheduledDate.toLocaleString()}`,
      job: updated
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Cancel Scheduled Email
app.post('/api/jobs/:id/cancel-schedule', requireAuth, async (req, res) => {
  try {
    const job = await db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found.' });

    job.status = 'Saved';
    job.scheduledAt = null;

    const updated = await db.saveJob(job);
    res.json({ ok: true, message: 'Scheduled email cancelled.', job: updated });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/applications', async (_req, res) => {
  try {
    const apps = await db.getAllApplications();
    res.json(apps);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/jobs/:id/status', requireAuth, async (req, res) => {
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
    }
    const updated = await db.saveJob(job);
    res.json(updated);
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

async function startServer() {
  await initDatabase();
  startEmailScheduler();

  app.listen(PORT, () => {
    console.log(`Job Assistant running at http://localhost:${PORT}`);
    if (process.env.TELEGRAM_BOT_TOKEN) {
      telegramLoop();
    }
  });
}

startServer();
