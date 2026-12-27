const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { isolateTestStore } = require('../helpers/testStore');
const { hashPassword, verifyPassword, parseCookies, SESSION_COOKIE_NAME } = require('../../auth');

function requestJson({ port, method = 'GET', urlPath, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : JSON.stringify(body);
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers
      }
    }, res => {
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => {
        let json = {};
        try { json = JSON.parse(raw || '{}'); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body: json, raw });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  isolateTestStore();
  const appKey = 'test-app-api-key-1234567890';
  const cronSecret = 'test-cron-secret-0987654321';
  const adminUser = 'testadmin';
  const adminPass = 'TestStrongPass!2026';

  process.env.APP_API_KEY = appKey;
  process.env.CRON_SECRET = cronSecret;
  process.env.ADMIN_USERNAME = adminUser;
  process.env.ADMIN_PASSWORD_HASH = hashPassword(adminPass);
  process.env.SCHEDULER_ENABLED = 'false';

  // 1. Password hashing & verification
  assert.strictEqual(verifyPassword(adminPass, process.env.ADMIN_PASSWORD_HASH), true);
  assert.strictEqual(verifyPassword('wrong-password', process.env.ADMIN_PASSWORD_HASH), false);
  assert.strictEqual(verifyPassword(adminPass, 'plaintext'), false);

  // 2. Ensure APP_API_KEY & secrets are never present in frontend assets
  const publicDir = path.join(__dirname, '..', '..', 'public');
  for (const file of fs.readdirSync(publicDir)) {
    const content = fs.readFileSync(path.join(publicDir, file), 'utf8');
    assert.strictEqual(content.includes('APP_API_KEY'), false, `Frontend file ${file} must not reference APP_API_KEY`);
    assert.strictEqual(content.includes('CRON_SECRET'), false, `Frontend file ${file} must not reference CRON_SECRET`);
    assert.strictEqual(content.includes(appKey), false, `Frontend file ${file} must not contain test API key`);
  }

  const app = require('../../server');
  const { db } = require('../../db');
  const server = app.listen(0);
  const port = server.address().port;

  try {
    // 3. Public minimal health check exposes no sensitive diagnostics when unauthenticated
    const healthAnon = await requestJson({ port, urlPath: '/api/health' });
    assert.strictEqual(healthAnon.status, 200);
    assert.deepStrictEqual(healthAnon.body, { ok: true });

    // 4. Unauthenticated requests rejected on protected endpoints
    for (const ep of ['/api/jobs', '/api/applications', '/api/scheduled', '/api/profiles', '/api/scheduler/watchdog', '/api/activity-logs']) {
      const res = await requestJson({ port, urlPath: ep });
      assert.strictEqual(res.status, 401, `${ep} must reject unauthenticated requests`);
    }

    // 5. APP_API_KEY Bearer authentication
    const badKey = await requestJson({ port, urlPath: '/api/jobs', headers: { Authorization: 'Bearer wrong-key' } });
    assert.strictEqual(badKey.status, 401);
    assert.strictEqual(badKey.raw.includes('wrong-key'), false);

    const goodKey = await requestJson({ port, urlPath: '/api/jobs', headers: { Authorization: `Bearer ${appKey}` } });
    assert.strictEqual(goodKey.status, 200);

    // Query parameter API keys must NOT be accepted
    const queryKey = await requestJson({ port, urlPath: `/api/jobs?apiKey=${appKey}` });
    assert.strictEqual(queryKey.status, 401);

    // 6. Browser login, session cookie flags, session fixation prevention, CSRF
    const badLogin = await requestJson({ port, method: 'POST', urlPath: '/api/auth/login', body: { username: adminUser, password: 'bad' } });
    assert.strictEqual(badLogin.status, 401);
    assert.strictEqual(badLogin.body.error, 'Invalid username or password.');

    const login1 = await requestJson({ port, method: 'POST', urlPath: '/api/auth/login', body: { username: adminUser, password: adminPass } });
    assert.strictEqual(login1.status, 200);
    assert.ok(login1.body.csrfToken);
    const setCookie1 = String(login1.headers['set-cookie']?.[0] || '');
    assert.ok(setCookie1.includes('HttpOnly'), 'Session cookie must be HttpOnly');
    assert.ok(setCookie1.includes('SameSite=Lax'), 'Session cookie must set SameSite=Lax');
    const token1 = parseCookies(setCookie1.split(';')[0])[SESSION_COOKIE_NAME];
    assert.ok(token1);

    // Second login must regenerate a brand new session token (prevent fixation)
    const login2 = await requestJson({
      port,
      method: 'POST',
      urlPath: '/api/auth/login',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${token1}` },
      body: { username: adminUser, password: adminPass }
    });
    assert.strictEqual(login2.status, 200);
    const setCookie2 = String(login2.headers['set-cookie']?.[0] || '');
    const token2 = parseCookies(setCookie2.split(';')[0])[SESSION_COOKIE_NAME];
    assert.notStrictEqual(token2, token1, 'Login must regenerate session token');
    const csrfToken = login2.body.csrfToken;

    // Session cookie works for GET
    const jobsWithSession = await requestJson({
      port,
      urlPath: '/api/jobs',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${token2}` }
    });
    assert.strictEqual(jobsWithSession.status, 200);

    // CSRF protection blocks cookie-authenticated mutation without X-CSRF-Token
    const mutNoCsrf = await requestJson({
      port,
      method: 'POST',
      urlPath: '/api/extract-job',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${token2}` },
      body: { text: 'Node.js Developer at Test Co' }
    });
    assert.strictEqual(mutNoCsrf.status, 403);

    const mutWithCsrf = await requestJson({
      port,
      method: 'POST',
      urlPath: '/api/extract-job',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${token2}`, 'X-CSRF-Token': csrfToken },
      body: { text: 'Node.js Developer at Test Co' }
    });
    assert.strictEqual(mutWithCsrf.status, 200);

    // 7. CRON_SECRET separation: neither APP_API_KEY nor browser session may bypass cron auth
    const cronWithAppKey = await requestJson({
      port,
      method: 'POST',
      urlPath: '/api/cron/dispatch-due',
      headers: { Authorization: `Bearer ${appKey}` }
    });
    assert.strictEqual(cronWithAppKey.status, 401);

    const cronWithSession = await requestJson({
      port,
      method: 'POST',
      urlPath: '/api/cron/dispatch-due',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${token2}`, 'X-CSRF-Token': csrfToken }
    });
    assert.strictEqual(cronWithSession.status, 401);

    const cronWithSecret = await requestJson({
      port,
      method: 'POST',
      urlPath: '/api/cron/dispatch-due',
      headers: { Authorization: `Bearer ${cronSecret}` }
    });
    assert.strictEqual(cronWithSecret.status, 200);

    // 8. Expired session rejected
    await db.createAuthSession({
      tokenHash: require('../../auth').hashToken('expired-token-xyz'),
      username: adminUser,
      csrfToken: 'csrf-expired',
      expiresAt: new Date(Date.now() - 60000)
    });
    const expiredRes = await requestJson({
      port,
      urlPath: '/api/jobs',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=expired-token-xyz` }
    });
    assert.strictEqual(expiredRes.status, 401);

    // 9. Logout invalidates session
    const logoutRes = await requestJson({
      port,
      method: 'POST',
      urlPath: '/api/auth/logout',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${token2}`, 'X-CSRF-Token': csrfToken }
    });
    assert.strictEqual(logoutRes.status, 200);

    const afterLogout = await requestJson({
      port,
      urlPath: '/api/jobs',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${token2}` }
    });
    assert.strictEqual(afterLogout.status, 401);

    // 10. Login rate limiting triggers 429 after 5 failed attempts
    for (let i = 0; i < 5; i++) {
      const r = await requestJson({ port, method: 'POST', urlPath: '/api/auth/login', body: { username: adminUser, password: 'wrong' } });
      assert.strictEqual(r.status, 401);
    }
    const limited = await requestJson({ port, method: 'POST', urlPath: '/api/auth/login', body: { username: adminUser, password: 'wrong' } });
    assert.strictEqual(limited.status, 429);

    console.log('Authentication, session, CSRF, APP_API_KEY, CRON_SECRET, and rate-limit checks passed');
  } finally {
    server.close();
    delete process.env.APP_API_KEY;
    delete process.env.CRON_SECRET;
    delete process.env.ADMIN_USERNAME;
    delete process.env.ADMIN_PASSWORD_HASH;
    delete process.env.SCHEDULER_ENABLED;
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
