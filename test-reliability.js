const assert = require('assert');
const crypto = require('crypto');
process.env.MONGODB_URI = '';
const app = require('./server');
const { db, initDatabase } = require('./db');
process.env.MONGODB_URI = '';

async function run() {
  await initDatabase();
  app.setSmtpTransportForTests({ sendMail: async () => ({ messageId: 'test-message-id', response: '250 accepted' }) });

  const makeJob = suffix => ({
    id: `smtp-test-${suffix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    parsed: { title: 'Test Engineer', company: 'Test Co' },
    status: 'Sending', recipient: 'recruiter@example.invalid', selectedProfileId: 'nodejs',
    emailDraft: { subject: 'Application', body: 'Test body' }
  });

  const acceptedJob = makeJob('accepted');
  const accepted = await app.sendEmailForJob(acceptedJob, { eventId: `evt-${acceptedJob.id}`, attemptNumber: 1 });
  assert.strictEqual((await db.findLatestAttemptForEvent(`evt-${acceptedJob.id}`)).status, 'accepted_by_provider');
  assert.strictEqual(accepted.job.status, 'Email sent');

  const rejectedJob = makeJob('rejected');
  app.setSmtpTransportForTests({ sendMail: async () => { const error = new Error('SMTP recipient rejected'); error.responseCode = 550; error.response = '550 rejected'; throw error; } });
  await assert.rejects(app.sendEmailForJob(rejectedJob, { eventId: `evt-${rejectedJob.id}`, attemptNumber: 1 }));
  assert.strictEqual((await db.findLatestAttemptForEvent(`evt-${rejectedJob.id}`)).status, 'confirmed_failure');

  const timeoutJob = makeJob('timeout');
  app.setSmtpTransportForTests({ sendMail: async () => { const error = new Error('SMTP connection timed out'); error.code = 'ETIMEDOUT'; throw error; } });
  await assert.rejects(app.sendEmailForJob(timeoutJob, { eventId: `evt-${timeoutJob.id}`, attemptNumber: 1 }));
  assert.strictEqual((await db.findLatestAttemptForEvent(`evt-${timeoutJob.id}`)).status, 'ambiguous');

  const retryJob = makeJob('retry'); const retryEventId = `evt-${retryJob.id}`;
  app.setSmtpTransportForTests({ sendMail: async () => { const error = new Error('SMTP rejected message'); error.responseCode = 550; throw error; } });
  await assert.rejects(app.sendEmailForJob(retryJob, { eventId: retryEventId, attemptNumber: 1 }));
  const firstAttempt = await db.findLatestAttemptForEvent(retryEventId);
  assert.strictEqual(firstAttempt.status, 'confirmed_failure');
  app.setSmtpTransportForTests({ sendMail: async () => ({ messageId: 'retry-success', response: '250 accepted' }) });
  await app.sendEmailForJob(retryJob, { eventId: retryEventId, attemptNumber: 2, authorizedRetry: true });
  const secondAttempt = await db.findEmailAttempt(require('crypto').createHash('sha256').update(`${retryJob.id}|${retryJob.recipient}|${retryEventId}|attempt-2`).digest('hex'));
  assert.ok(secondAttempt && secondAttempt.attemptId !== firstAttempt.attemptId, 'Confirmed retry must create a new attempt ID');

  const history = await db.getEmailAttempts(firstAttempt.attemptId);
  assert.strictEqual(history.length, 2, 'Attempt outcome must be appended separately');
  assert.strictEqual(history[0].status, 'in_flight');
  assert.strictEqual(history[1].status, 'confirmed_failure');

  app.resetSmtpTransport();

  // Security & Auth separation checks (APP_API_KEY vs CRON_SECRET, no query param secrets)
  const http = require('http');
  process.env.APP_API_KEY = 'app-secret-123';
  process.env.CRON_SECRET = 'cron-secret-456';
  process.env.SCHEDULER_ENABLED = 'false';
  const server = app.listen(0);
  const port = server.address().port;
  const req = (method, urlPath, headers = {}) => new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body || '{}') }));
    });
    r.on('error', reject);
    r.end();
  });

  try {
    // 1. Protected endpoints reject missing key even with same-origin header
    const noAuthJobs = await req('GET', '/api/jobs', { Origin: `http://127.0.0.1:${port}` });
    assert.strictEqual(noAuthJobs.status, 401, 'Protected /api/jobs must reject missing API key even with same-origin header');

    // 2. Query param secret must not authorize
    const queryAuthJobs = await req('GET', `/api/jobs?api_key=${process.env.APP_API_KEY}`);
    assert.strictEqual(queryAuthJobs.status, 401, 'API key in query parameter must be rejected');

    // 3. Valid X-API-Key authorizes protected endpoint & watchdog returns all required metrics
    const watchdogRes = await req('GET', '/api/scheduler/watchdog', { 'X-API-Key': process.env.APP_API_KEY });
    assert.strictEqual(watchdogRes.status, 200);
    assert.ok('scheduledEventCount' in watchdogRes.body.metrics);
    assert.ok('overdueEventCount' in watchdogRes.body.metrics);
    assert.ok('ambiguousAttemptCount' in watchdogRes.body.metrics);
    assert.ok('failedEventCount' in watchdogRes.body.metrics);
    assert.ok('dbConnected' in watchdogRes.body.metrics);
    assert.ok('dbInitialized' in watchdogRes.body.metrics);

    // 4. Cron endpoint rejects APP_API_KEY and accepts only CRON_SECRET
    const cronWithAppKey = await req('POST', '/api/scheduler/dispatch-due', { Authorization: `Bearer ${process.env.APP_API_KEY}` });
    assert.strictEqual(cronWithAppKey.status, 401, 'Cron endpoint must NOT accept APP_API_KEY');
    const cronWithCronKey = await req('POST', '/api/scheduler/dispatch-due', { Authorization: `Bearer ${process.env.CRON_SECRET}` });
    assert.strictEqual(cronWithCronKey.status, 200, 'Cron endpoint must accept CRON_SECRET');
  } finally {
    server.close();
    delete process.env.APP_API_KEY;
    delete process.env.CRON_SECRET;
    delete process.env.SCHEDULER_ENABLED;
  }

  // Verify scheduler refuses to start when DB is uninitialized (e.g. failed migration)
  const { resetDatabaseStateForTests } = require('./db');
  resetDatabaseStateForTests();
  assert.throws(
    () => app.startEmailScheduler(),
    /SCHEDULER_INIT_ERROR/i,
    'Scheduler must refuse to start when database is uninitialized'
  );
  await initDatabase();

  console.log('SMTP reliability tests passed: acceptance, confirmed failure, ambiguous timeout, append-only history, and new-ID retry.');
}

run().catch(error => { console.error(error); app.resetSmtpTransport(); process.exitCode = 1; });
