const crypto = require('crypto');

const SESSION_COOKIE_NAME = 'jf_session';
const DEFAULT_SESSION_TTL_HOURS = 24;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

function constantTimeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function generateRandomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function hashPassword(plainPassword) {
  if (typeof plainPassword !== 'string' || plainPassword.length < 8) {
    throw new Error('Password must be a string of at least 8 characters.');
  }
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(plainPassword, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

function verifyPassword(plainPassword, storedHash) {
  if (typeof plainPassword !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p) || n < 1024 || r < 1 || p < 1) {
    return false;
  }
  try {
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    if (salt.length < 8 || expected.length < 16) return false;
    const actual = crypto.scryptSync(plainPassword, salt, expected.length, { N: n, r, p });
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function parseCookies(cookieHeader = '') {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function extractBearerToken(req) {
  const header = req.headers?.authorization || '';
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return '';
  return header.slice(7).trim();
}

function getSessionTtlMs() {
  const hours = Number(process.env.SESSION_TTL_HOURS || DEFAULT_SESSION_TTL_HOURS);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 720) {
    return DEFAULT_SESSION_TTL_HOURS * 60 * 60 * 1000;
  }
  return Math.round(hours * 60 * 60 * 1000);
}

function buildSessionCookie(token, maxAgeSeconds, isProduction = process.env.NODE_ENV === 'production') {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`
  ];
  if (isProduction) attrs.push('Secure');
  return attrs.join('; ');
}

function clearSessionCookie(isProduction = process.env.NODE_ENV === 'production') {
  return buildSessionCookie('', 0, isProduction);
}

function createLoginRateLimiter({ windowMs = 15 * 60 * 1000, maxAttempts = 5 } = {}) {
  const attempts = new Map();

  function keyFor(req) {
    return String(req.ip || req.socket?.remoteAddress || 'unknown');
  }

  function prune(list, now) {
    return list.filter(ts => now - ts < windowMs);
  }

  return {
    check(req) {
      const key = keyFor(req);
      const now = Date.now();
      const recent = prune(attempts.get(key) || [], now);
      if (recent.length) attempts.set(key, recent);
      else attempts.delete(key);
      if (recent.length >= maxAttempts) {
        const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - recent[0])) / 1000));
        return { allowed: false, retryAfterSec };
      }
      return { allowed: true, retryAfterSec: 0 };
    },
    recordFailure(req) {
      const key = keyFor(req);
      const now = Date.now();
      const recent = prune(attempts.get(key) || [], now);
      recent.push(now);
      attempts.set(key, recent);
    },
    reset(req) {
      attempts.delete(keyFor(req));
    },
    clearAll() {
      attempts.clear();
    }
  };
}
// function validateAdminCredentials checks if the provided username and password match the expected admin credentials stored in environment variables. It returns an object indicating whether the credentials are configured and valid.
function validateAdminCredentials(username, password) {
  const expectedUser = (process.env.ADMIN_USERNAME || '').trim();
  const expectedHash = (process.env.ADMIN_PASSWORD_HASH || '').trim();
  if (!expectedUser || !expectedHash) return { configured: false, valid: false };

  const userOk = constantTimeEquals(String(username || '').trim(), expectedUser);
  const passOk = verifyPassword(String(password || ''), expectedHash);
  return { configured: true, valid: userOk && passOk };
}

function verifyAppApiKey(req) {
  const expectedKey = (process.env.APP_API_KEY || '').trim();
  if (!expectedKey) return false;
  const supplied = extractBearerToken(req);
  if (!supplied) return false;
  return constantTimeEquals(supplied, expectedKey);
}

function verifyCronSecret(req) {
  const expectedSecret = (process.env.CRON_SECRET || '').trim();
  if (!expectedSecret) return false;
  const supplied = extractBearerToken(req);
  if (!supplied) return false;
  return constantTimeEquals(supplied, expectedSecret);
}

module.exports = {
  SESSION_COOKIE_NAME,
  constantTimeEquals,
  hashToken,
  generateRandomToken,
  hashPassword,
  verifyPassword,
  parseCookies,
  extractBearerToken,
  getSessionTtlMs,
  buildSessionCookie,
  clearSessionCookie,
  createLoginRateLimiter,
  validateAdminCredentials,
  verifyAppApiKey,
  verifyCronSecret
};
