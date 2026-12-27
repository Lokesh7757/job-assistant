const dns = require('dns').promises;
const net = require('net');
const { extractJobDetails } = require('./jobDetails');

const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB

const TRACKING_PARAMS = new Set([
  'trk', 'trkinfo', 'refid', 'trackingid', 'fbclid', 'gclid',
  'mc_cid', 'mc_eid', 'lipi', 'midtoken', 'midsig', 'otptoken',
  'ebp', 'ref', 'source', 'rcm', 'utm_source', 'utm_medium',
  'utm_campaign', 'utm_term', 'utm_content', 'original_referer'
]);

const PRIVATE_HOST_RE = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|::1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+)$/i;

function isPrivateOrReservedIp(ip = '') {
  const raw = String(ip || '').trim().toLowerCase();
  if (!raw) return true;
  // Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1)
  const v4Mapped = raw.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  const target = v4Mapped ? v4Mapped[1] : raw;
  const family = net.isIP(target);
  if (family === 4) {
    const [a, b] = target.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }
  if (family === 6) {
    if (target === '::' || target === '::1') return true;
    if (target.startsWith('fc') || target.startsWith('fd')) return true; // Unique local
    if (target.startsWith('fe8') || target.startsWith('fe9') || target.startsWith('fea') || target.startsWith('feb')) return true; // Link-local
    if (target.startsWith('ff')) return true; // Multicast
    return false;
  }
  return true;
}

async function verifyHostNotPrivate(urlObj, dnsLookupFn = dns.lookup) {
  const hostname = urlObj.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      return { safe: false, error: 'Private, loopback, or reserved IP destinations are not allowed.' };
    }
    return { safe: true };
  }
  try {
    const addresses = await dnsLookupFn(hostname, { all: true, verbatim: true });
    if (!Array.isArray(addresses) || addresses.length === 0) {
      return { safe: false, error: 'Could not resolve destination host.' };
    }
    for (const entry of addresses) {
      const addr = typeof entry === 'string' ? entry : entry?.address;
      if (isPrivateOrReservedIp(addr)) {
        return { safe: false, error: 'Destination resolves to a private or reserved network address.' };
      }
    }
    return { safe: true };
  } catch {
    return { safe: false, error: 'Could not resolve destination host.' };
  }
}

async function readResponseWithSizeLimit(response, maxBytes = MAX_RESPONSE_BYTES) {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          throw new Error('RESPONSE_TOO_LARGE');
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.cancel().catch(() => {});
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error('RESPONSE_TOO_LARGE');
  }
  return text;
}

function validateSourceUrl(rawUrl = '') {
  const originalSourceUrl = String(rawUrl || '').trim();
  if (!originalSourceUrl) {
    return { valid: false, error: 'Please enter a job source URL.', originalSourceUrl: '' };
  }
  let parsed;
  try {
    parsed = new URL(originalSourceUrl);
  } catch {
    return { valid: false, error: 'Enter a valid full URL starting with https:// or http://.', originalSourceUrl };
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) {
    return { valid: false, error: 'Only http:// and https:// URLs are supported.', originalSourceUrl };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'URLs with embedded credentials are not allowed.', originalSourceUrl };
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    PRIVATE_HOST_RE.test(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    (net.isIP(hostname) && isPrivateOrReservedIp(hostname))
  ) {
    return { valid: false, error: 'Private or local network URLs are not allowed.', originalSourceUrl };
  }
  return { valid: true, url: parsed, originalSourceUrl };
}

function detectPlatform(url) {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname.toLowerCase();
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) {
    if (/^\/jobs\/view\//.test(path) || /^\/jobs\/collections\//.test(path) || url.searchParams.has('currentJobId')) {
      return 'linkedin_job';
    }
    if (/^\/posts\//.test(path) || /^\/feed\/update\//.test(path) || /urn:li:(?:activity|ugcpost|share)/i.test(url.pathname)) {
      return 'linkedin_post';
    }
    return 'linkedin_other';
  }
  if (host.includes('naukri.com')) return 'naukri';
  if (host.includes('indeed.com')) return 'indeed';
  if (host.includes('greenhouse.io')) return 'greenhouse';
  if (host.includes('lever.co')) return 'lever';
  if (host.includes('ashbyhq.com')) return 'ashby';
  return 'generic_web';
}

function canonicalizeUrl(rawUrl = '') {
  const validation = validateSourceUrl(rawUrl);
  if (!validation.valid) return '';
  const u = new URL(validation.url.toString());
  let host = u.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) {
    host = 'linkedin.com';
  }
  for (const key of Array.from(u.searchParams.keys())) {
    const lower = key.toLowerCase();
    if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) {
      u.searchParams.delete(key);
    }
  }
  u.hash = '';
  const pathname = u.pathname.replace(/\/+$/, '') || '/';

  // Normalize LinkedIn job ID URL if present
  if (host === 'linkedin.com') {
    const currentJobId = u.searchParams.get('currentJobId');
    if (currentJobId && /^\d{7,}$/.test(currentJobId)) {
      return `https://linkedin.com/jobs/view/${currentJobId}`;
    }
    const jobMatch = pathname.match(/^\/jobs\/view\/(?:.*-)?(\d[a-z0-9]{7,})$/i);
    if (jobMatch) {
      return `https://linkedin.com/jobs/view/${jobMatch[1].toLowerCase()}`;
    }
  }

  u.searchParams.sort();
  const qs = u.searchParams.toString();
  return `https://${host}${pathname}${qs ? `?${qs}` : ''}`;
}

function decodeHtmlEntities(str = '') {
  return String(str || '')
    .replace(/\r\n?/g, '\n')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripTagsToText(html = '') {
  return decodeHtmlEntities(
    String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  ).replace(/ \n /g, '\n');
}

function extractMetaTag(html = '', names = []) {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, 'i');
    const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, 'i');
    const match = html.match(re1) || html.match(re2);
    if (match?.[1]) return decodeHtmlEntities(match[1]);
  }
  return '';
}

function findJobPostingJsonLd(node) {
  if (!node || typeof node !== 'object') return null;
  const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
  if (types.includes('JobPosting')) return node;
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      const found = findJobPostingJsonLd(val);
      if (found) return found;
    }
  }
  return null;
}

function extractJsonLdJobPosting(html = '') {
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    try {
      const data = JSON.parse(match[1].trim());
      const posting = findJobPostingJsonLd(data);
      if (posting) return posting;
    } catch {
      // ignore malformed JSON-LD blocks safely
    }
  }
  return null;
}

function looksBlockedOrAuthWall(status, html = '', finalUrl = '') {
  if ([401, 403, 429, 999].includes(status)) return true;
  if (/linkedin\.com\/(?:login|uas\/login|authwall|checkpoint)/i.test(finalUrl)) return true;
  if (/(?:sign in to linkedin|join linkedin|authwall|captcha|verify you are human)/i.test(html.slice(0, 8000)) &&
      !extractJsonLdJobPosting(html)) {
    return true;
  }
  return false;
}

function parseJobFromHtml(html = '', platform = 'generic_web') {
  const posting = extractJsonLdJobPosting(html);
  const ogTitle = extractMetaTag(html, ['og:title', 'twitter:title']);
  const ogDesc = extractMetaTag(html, ['og:description', 'twitter:description', 'description']);
  const titleTagMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleTagMatch ? decodeHtmlEntities(titleTagMatch[1]) : '';

  let structuredTextParts = [];
  let structuredOverrides = {};

  if (posting) {
    const locObj = Array.isArray(posting.jobLocation) ? posting.jobLocation[0] : posting.jobLocation;
    const addr = locObj?.address || {};
    const location = [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(Boolean).join(', ');
    const description = stripTagsToText(posting.description || '');
    const company = posting.hiringOrganization?.name ? decodeHtmlEntities(posting.hiringOrganization.name) : '';
    const title = posting.title ? decodeHtmlEntities(posting.title) : '';
    const workMode = posting.jobLocationType === 'TELECOMMUTE' ? 'Remote' : '';
    const experience = posting.experienceRequirements
      ? (typeof posting.experienceRequirements === 'string'
        ? decodeHtmlEntities(posting.experienceRequirements)
        : decodeHtmlEntities(posting.experienceRequirements.monthsOfExperience
          ? `${Math.round(posting.experienceRequirements.monthsOfExperience / 12)} years`
          : ''))
      : '';

    structuredOverrides = { title, company, location, workMode, experience, description };
    structuredTextParts = [
      title && `Job title: ${title}`,
      company && `Company: ${company}`,
      location && `Location: ${location}`,
      workMode && `Work mode: ${workMode}`,
      experience && `Experience: ${experience}`,
      description
    ].filter(Boolean);
  } else {
    const mainMatch = html.match(/<(?:main|article)[^>]*>([\s\S]*?)<\/(?:main|article)>/i);
    const bodyText = mainMatch ? stripTagsToText(mainMatch[1]) : stripTagsToText(html);
    if (ogTitle) structuredTextParts.push(ogTitle);
    if (ogDesc) structuredTextParts.push(ogDesc);
    if (bodyText && bodyText.length > (ogDesc || '').length) {
      structuredTextParts.push(bodyText.slice(0, 20000));
    } else if (!structuredTextParts.length && pageTitle) {
      structuredTextParts.push(pageTitle);
    }
  }

  const combinedText = structuredTextParts.join('\n\n').trim().slice(0, 40000);
  const extracted = extractJobDetails(combinedText);

  const parsed = {
    title: structuredOverrides.title || extracted.title || '',
    company: structuredOverrides.company || extracted.company || '',
    location: structuredOverrides.location || extracted.location || '',
    workMode: structuredOverrides.workMode || extracted.workMode || '',
    experience: structuredOverrides.experience || extracted.experience || '',
    requiredSkills: extracted.requiredSkills || [],
    preferredSkills: extracted.preferredSkills || [],
    skills: extracted.skills || [],
    description: structuredOverrides.description || (combinedText.length >= 20 ? combinedText : ''),
    responsibilities: extracted.responsibilities || [],
    email: extracted.email || ''
  };

  // For LinkedIn post titles like "Jane Doe posted on LinkedIn", never invent a job title from the author name
  if (platform === 'linkedin_post' && /\bposted on linkedin\b/i.test(parsed.title)) {
    parsed.title = '';
  }

  return parsed;
}

function buildFieldWarnings(parsed = {}) {
  const missingFields = [];
  const warnings = [];
  const checks = [
    ['title', 'Job title'],
    ['company', 'Company'],
    ['location', 'Location'],
    ['experience', 'Experience requirements'],
    ['email', 'Recruitment email'],
    ['description', 'Job description']
  ];
  for (const [key, label] of checks) {
    if (!parsed[key] || (typeof parsed[key] === 'string' && !parsed[key].trim())) {
      missingFields.push(label);
    }
  }
  if (!parsed.requiredSkills?.length) {
    missingFields.push('Required skills');
  }
  if (missingFields.length) {
    warnings.push(`Missing or undetected fields: ${missingFields.join(', ')}. Review and complete manually before saving.`);
  }
  return { missingFields, warnings };
}

async function extractJobFromUrl(rawUrl = '', options = {}) {
  const extractedAt = new Date().toISOString();
  const validation = validateSourceUrl(rawUrl);
  if (!validation.valid) {
    return {
      ok: false,
      status: 'invalid_url',
      platform: 'unknown',
      originalSourceUrl: validation.originalSourceUrl,
      canonicalUrl: '',
      extractedAt,
      parsed: null,
      warnings: [validation.error],
      missingFields: [],
      error: validation.error,
      fallbackRequired: true
    };
  }

  const originalSourceUrl = validation.originalSourceUrl;
  const canonicalUrl = canonicalizeUrl(originalSourceUrl);
  const platform = detectPlatform(validation.url);
  const fetchFn = options.fetchImpl || global.fetch;
  const timeoutMs = Number(options.timeoutMs) || 8000;
  const maxRedirects = Number.isInteger(options.maxRedirects) ? options.maxRedirects : MAX_REDIRECTS;
  const maxResponseBytes = Number(options.maxResponseBytes) || MAX_RESPONSE_BYTES;
  const dnsLookupFn = options.dnsLookupFn || dns.lookup;
  const shouldSkipDns = options.skipDnsCheck === true;

  if (typeof fetchFn !== 'function') {
    return {
      ok: false,
      status: 'error',
      platform,
      originalSourceUrl,
      canonicalUrl,
      extractedAt,
      parsed: null,
      warnings: ['HTTP fetch is unavailable in this runtime. Paste the job description manually.'],
      missingFields: [],
      error: 'Fetch unavailable',
      fallbackRequired: true
    };
  }

  let currentUrl = canonicalUrl || originalSourceUrl;
  let currentUrlObj = validation.url;
  let response;
  let finalUrl = currentUrl;
  const deadline = Date.now() + timeoutMs;

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      if (!shouldSkipDns) {
        const hostCheck = await verifyHostNotPrivate(currentUrlObj, dnsLookupFn);
        if (!hostCheck.safe) {
          return {
            ok: false,
            status: 'invalid_url',
            platform,
            originalSourceUrl,
            canonicalUrl,
            extractedAt,
            parsed: null,
            warnings: [hostCheck.error],
            missingFields: [],
            error: hostCheck.error,
            fallbackRequired: true
          };
        }
      }

      const remainingMs = Math.max(100, deadline - Date.now());
      response = await fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        signal: AbortSignal.timeout(remainingMs),
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; JobFlowAssistant/1.0)',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        }
      });

      const isRedirect = response.status >= 300 && response.status < 400;
      const location = response.headers && typeof response.headers.get === 'function'
        ? response.headers.get('location')
        : null;

      if (isRedirect && location) {
        if (hop >= maxRedirects) {
          return {
            ok: false,
            status: 'error',
            platform,
            originalSourceUrl,
            canonicalUrl,
            extractedAt,
            parsed: null,
            warnings: ['Too many redirects while reading the source URL. Please paste the job description manually below.'],
            missingFields: [],
            error: 'Too many redirects.',
            fallbackRequired: true
          };
        }
        let nextRawUrl;
        try {
          nextRawUrl = new URL(location, currentUrl).toString();
        } catch {
          return {
            ok: false,
            status: 'invalid_url',
            platform,
            originalSourceUrl,
            canonicalUrl,
            extractedAt,
            parsed: null,
            warnings: ['Source redirected to an invalid URL. Please paste the job description manually below.'],
            missingFields: [],
            error: 'Invalid redirect destination.',
            fallbackRequired: true
          };
        }
        const hopValidation = validateSourceUrl(nextRawUrl);
        if (!hopValidation.valid) {
          return {
            ok: false,
            status: 'invalid_url',
            platform,
            originalSourceUrl,
            canonicalUrl,
            extractedAt,
            parsed: null,
            warnings: [`Blocked redirect destination: ${hopValidation.error}`],
            missingFields: [],
            error: `Blocked redirect: ${hopValidation.error}`,
            fallbackRequired: true
          };
        }
        currentUrl = nextRawUrl;
        currentUrlObj = hopValidation.url;
        finalUrl = currentUrl;
        continue;
      }

      finalUrl = response.url || currentUrl;
      break;
    }
  } catch (err) {
    const isTimeout = err.name === 'TimeoutError' || err.name === 'AbortError' || /timeout/i.test(err.message || '');
    return {
      ok: false,
      status: isTimeout ? 'timeout' : 'error',
      platform,
      originalSourceUrl,
      canonicalUrl,
      extractedAt,
      parsed: null,
      warnings: [
        isTimeout
          ? 'The source page timed out. Paste the job description manually below.'
          : 'Could not retrieve the source page. Paste the job description manually below.'
      ],
      missingFields: [],
      error: isTimeout ? 'Request timed out.' : (err.message || 'Network error'),
      fallbackRequired: true
    };
  }

  let html = '';
  try {
    html = await readResponseWithSizeLimit(response, maxResponseBytes);
  } catch (err) {
    if (err && err.message === 'RESPONSE_TOO_LARGE') {
      return {
        ok: false,
        status: 'error',
        platform,
        originalSourceUrl,
        canonicalUrl,
        extractedAt,
        parsed: null,
        warnings: ['The source page exceeded the maximum allowed size. Please paste the job description manually below.'],
        missingFields: [],
        error: 'Response too large.',
        fallbackRequired: true
      };
    }
    html = '';
  }

  if (looksBlockedOrAuthWall(response.status, html, finalUrl)) {
    const platformLabel = platform.startsWith('linkedin') ? 'LinkedIn' : 'This website';
    return {
      ok: false,
      status: 'blocked',
      platform,
      originalSourceUrl,
      canonicalUrl,
      extractedAt,
      parsed: null,
      warnings: [
        `${platformLabel} blocked automated reading or requires sign-in (HTTP ${response.status}). The original source URL has been preserved — please paste the job description manually below.`
      ],
      missingFields: [],
      error: `${platformLabel} blocked automated extraction (HTTP ${response.status}).`,
      fallbackRequired: true
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      status: 'error',
      platform,
      originalSourceUrl,
      canonicalUrl,
      extractedAt,
      parsed: null,
      warnings: [`Source returned HTTP ${response.status}. Please paste the job description manually below.`],
      missingFields: [],
      error: `HTTP ${response.status}`,
      fallbackRequired: true
    };
  }

  const parsed = parseJobFromHtml(html, platform);
  const { missingFields, warnings } = buildFieldWarnings(parsed);
  const hasCoreContent = Boolean(parsed.title || parsed.description);
  const isComplete = Boolean(parsed.title && parsed.company && parsed.description);

  if (!hasCoreContent) {
    return {
      ok: false,
      status: 'blocked',
      platform,
      originalSourceUrl,
      canonicalUrl,
      extractedAt,
      parsed: null,
      warnings: ['No usable job details could be extracted from this page. Please paste the job description manually below.'],
      missingFields,
      error: 'No usable job content found.',
      fallbackRequired: true
    };
  }

  return {
    ok: true,
    status: isComplete ? 'success' : 'partial',
    platform,
    originalSourceUrl,
    canonicalUrl,
    extractedAt,
    parsed: {
      ...parsed,
      originalSourceUrl,
      canonicalUrl,
      sourcePlatform: platform,
      extractedAt
    },
    warnings,
    missingFields,
    error: null,
    fallbackRequired: !isComplete
  };
}

module.exports = {
  validateSourceUrl,
  isPrivateOrReservedIp,
  verifyHostNotPrivate,
  readResponseWithSizeLimit,
  detectPlatform,
  canonicalizeUrl,
  parseJobFromHtml,
  extractJobFromUrl
};
