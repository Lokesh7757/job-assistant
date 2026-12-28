const assert = require('assert');
const fs = require('fs');
const path = require('path');

require('../helpers/testStore').isolateTestStore();
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = '';
process.env.APP_API_KEY = 'test-jf145-api-key';
delete process.env.GMAIL_USER;
delete process.env.GMAIL_APP_PASSWORD;

const app = require('../../server');
const { db, initDatabase } = require('../../db');

async function request(baseUrl, route, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${process.env.APP_API_KEY}`,
    ...(options.headers || {})
  };
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function run() {
  // 1. Source-level environment loader regression check
  const serverSource = fs.readFileSync(path.resolve(__dirname, '../../server.js'), 'utf8');
  assert.ok(!/\bloadEnvironment\s*\(/.test(serverSource), 'server.js must not call undefined loadEnvironment()');
  assert.ok(serverSource.includes("require('dotenv').config()"), 'server.js must load dotenv at startup');

  await initDatabase();
  const server = app.listen(0);
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let sends = 0;

  try {
    // 2. Missing SMTP env vars return HTTP 500 (not HTTP 400 and never ReferenceError)
    const testJob = {
      id: 'jf145-missing-smtp',
      parsed: { title: 'Backend Engineer', company: 'Example Corp' },
      status: 'Draft',
      recipient: 'hr@example.invalid',
      selectedProfileId: 'nodejs',
      emailDraft: { subject: 'Application', body: 'Synthetic JF-145 test body' }
    };
    await db.saveJob(testJob);

    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const missingRes = await request(baseUrl, `/api/jobs/${testJob.id}/send`, { method: 'POST', body: '{}' });
      assert.strictEqual(missingRes.status, 500, `Expected 500 for missing SMTP config, got ${missingRes.status}`);
      assert.ok(!/loadEnvironment/i.test(String(missingRes.body.error || '')), 'Must not throw loadEnvironment error');
      assert.ok(/GMAIL_USER|GMAIL_APP_PASSWORD/i.test(String(missingRes.body.error || '')), 'Should report missing SMTP vars without values');
      assert.strictEqual((await db.getEmailAttemptsForJob(testJob.id)).length, 0, 'Must not create EmailAttempt when SMTP config is missing');
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }

    // 3. Mocked send succeeds without calling loadEnvironment and prevents duplicate resend
    app.setSmtpTransportForTests({
      sendMail: async () => {
        sends++;
        return { messageId: 'jf145-accepted-1', response: '250 accepted' };
      }
    });
    const sentRes = await request(baseUrl, `/api/jobs/${testJob.id}/send`, { method: 'POST', body: '{}' });
    assert.strictEqual(sentRes.status, 200, `Expected 200 on mocked send, got ${sentRes.status}`);
    assert.strictEqual(sends, 1);

    const dupRes = await request(baseUrl, `/api/jobs/${testJob.id}/send`, { method: 'POST', body: '{}' });
    assert.ok([409, 200].includes(dupRes.status), `Expected 409 or idempotent 200 on duplicate send, got ${dupRes.status}`);
    assert.strictEqual(sends, 1, 'Duplicate send must not transmit email a second time');

    // 4. Ambiguous SMTP failure returns 500 and blocks automatic retry
    const ambJob = {
      id: 'jf145-ambiguous',
      parsed: { title: 'Fullstack Engineer', company: 'Ambiguous Corp' },
      status: 'Draft',
      recipient: 'jobs@example.invalid',
      selectedProfileId: 'fullstack',
      emailDraft: { subject: 'Application', body: 'Synthetic ambiguity test' }
    };
    await db.saveJob(ambJob);
    app.setSmtpTransportForTests({
      sendMail: async () => {
        sends++;
        throw new Error('Socket closed after DATA');
      }
    });
    const ambRes = await request(baseUrl, `/api/jobs/${ambJob.id}/send`, { method: 'POST', body: '{}' });
    assert.strictEqual(ambRes.status, 500, `Expected 500 for unexpected SMTP transport error, got ${ambRes.status}`);
    const attempts = await db.getEmailAttemptsForJob(ambJob.id);
    assert.strictEqual(attempts[0].status, 'ambiguous');
    const sendsBeforeRetry = sends;
    const retryRes = await request(baseUrl, `/api/jobs/${ambJob.id}/send`, { method: 'POST', body: '{}' });
    assert.ok(retryRes.status >= 400, 'Retry of ambiguous attempt must be blocked');
    assert.strictEqual(sends, sendsBeforeRetry, 'Must never automatically retry ambiguous SMTP outcome');

    console.log('JF-145 send/env regression tests: passed');
  } finally {
    app.resetSmtpTransport();
    server.close();
  }
}

run().catch(err => { console.error(err); process.exitCode = 1; });
