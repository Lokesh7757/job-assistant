const assert = require('assert');
const http = require('http');
require('../helpers/testStore').isolateTestStore();
process.env.MONGODB_URI = '';
process.env.NODE_ENV = 'test';

const app = require('../../server');
const { db, initDatabase, resetDatabaseStateForTests } = require('../../db');

function makeJob(id, overrides = {}) {
  return {
    id,
    parsed: { title: 'Backend Engineer', company: 'Acme Corp' },
    status: 'Scheduled',
    recipient: 'recruiter@example.invalid',
    selectedProfileId: 'nodejs',
    emailDraft: { subject: 'Application for Backend Engineer', body: 'Mock test body' },
    scheduledAt: new Date(Date.now() - 60_000).toISOString(),
    ...overrides
  };
}

function makeEvent(eventId, jobId, scheduledAt, overrides = {}) {
  return {
    eventId,
    jobId,
    scheduledAt: scheduledAt instanceof Date ? scheduledAt.toISOString() : scheduledAt,
    status: 'pending',
    retryCount: 0,
    payload: {
      recipient: 'recruiter@example.invalid',
      profileId: 'nodejs',
      subject: 'Application for Backend Engineer',
      body: 'Mock test body'
    },
    ...overrides
  };
}

function httpRequest(port, method, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        let json = {};
        try { json = JSON.parse(body || '{}'); } catch {}
        resolve({ status: res.statusCode, body: json });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function run() {
  await initDatabase();

  let sendCalls = [];
  const setMockTransport = handler => {
    app.setSmtpTransportForTests({
      sendMail: async msg => {
        sendCalls.push({ to: msg.to, subject: msg.subject, at: Date.now() });
        return handler(msg);
      }
    });
  };

  try {
    // 1. Future scheduled event is NOT sent early
    sendCalls = [];
    setMockTransport(async () => ({ messageId: 'future-msg', response: '250 OK' }));
    const futureTime = new Date(Date.now() + 60 * 60 * 1000);
    await db.saveJob(makeJob('job-future', { scheduledAt: futureTime.toISOString() }));
    await db.createScheduledEvent(makeEvent('evt-future', 'job-future', futureTime));
    const directClaim = await db.claimScheduledEvent('evt-future', 'test-worker');
    assert.strictEqual(directClaim, null, 'Future event must not be claimed early');
    const futureRes = await app.dispatchDueScheduledJobs({ allowWhenDisabled: true });
    assert.strictEqual(futureRes.dispatched, 0, 'Future event must not be dispatched early');
    assert.strictEqual(sendCalls.length, 0, 'No SMTP call for future event');

    // 2. Due event is claimed and processed
    sendCalls = [];
    setMockTransport(async () => ({ messageId: 'due-msg-1', response: '250 OK' }));
    const dueTime = new Date(Date.now() - 5_000);
    await db.saveJob(makeJob('job-due', { scheduledAt: dueTime.toISOString() }));
    await db.createScheduledEvent(makeEvent('evt-due', 'job-due', dueTime));
    const dueRes = await app.dispatchDueScheduledJobs({ allowWhenDisabled: true });
    assert.strictEqual(dueRes.dispatched, 1, 'Due event must be dispatched');
    assert.strictEqual(sendCalls.length, 1, 'SMTP must be called once for due event');
    const dueJob = await db.getJobById('job-due');
    assert.strictEqual(dueJob.status, 'Email sent');
    assert.strictEqual((await db.findLatestAttemptForEvent('evt-due')).status, 'accepted_by_provider');

    // 3. Overdue event is processed after a missed cron invocation
    sendCalls = [];
    setMockTransport(async () => ({ messageId: 'overdue-msg-1', response: '250 OK' }));
    const overdueTime = new Date(Date.now() - 30 * 60 * 1000);
    await db.saveJob(makeJob('job-overdue', { scheduledAt: overdueTime.toISOString() }));
    await db.createScheduledEvent(makeEvent('evt-overdue', 'job-overdue', overdueTime));
    const overdueRes = await app.dispatchDueScheduledJobs({ allowWhenDisabled: true });
    assert.strictEqual(overdueRes.dispatched, 1, 'Overdue event must be dispatched');
    assert.strictEqual((await db.getJobById('job-overdue')).status, 'Email sent');

    // 4. Invalid cron token is rejected (401) and missing CRON_SECRET returns 500
    const server = app.listen(0);
    const port = server.address().port;
    try {
      delete process.env.CRON_SECRET;
      const missingSecretRes = await httpRequest(port, 'POST', '/api/cron/dispatch-due');
      assert.strictEqual(missingSecretRes.status, 500, 'Missing CRON_SECRET must return 500');

      process.env.CRON_SECRET = 'valid-test-cron-secret';
      const noTokenRes = await httpRequest(port, 'POST', '/api/cron/dispatch-due');
      assert.strictEqual(noTokenRes.status, 401, 'Missing Bearer token must return 401');

      const badTokenRes = await httpRequest(port, 'POST', '/api/cron/dispatch-due', {
        Authorization: 'Bearer wrong-secret'
      });
      assert.strictEqual(badTokenRes.status, 401, 'Invalid Bearer token must return 401');

      const goodTokenRes = await httpRequest(port, 'POST', '/api/cron/dispatch-due', {
        Authorization: `Bearer ${process.env.CRON_SECRET}`
      });
      assert.strictEqual(goodTokenRes.status, 200, 'Valid Bearer token must return 200');
      assert.strictEqual(goodTokenRes.body.ok, true);
      assert.ok(goodTokenRes.body.timestampIST, 'Response should include IST timestamp');
    } finally {
      server.close();
      delete process.env.CRON_SECRET;
    }

    // 5. Database initialization failure is reported correctly
    resetDatabaseStateForTests();
    await assert.rejects(
      () => app.dispatchDueScheduledJobs({ allowWhenDisabled: true }),
      /SCHEDULER_DB_UNINITIALIZED/i,
      'Uninitialized DB must throw SCHEDULER_DB_UNINITIALIZED'
    );
    await initDatabase();

    // 6. SMTP confirmed failure is handled safely
    sendCalls = [];
    setMockTransport(async () => {
      const err = new Error('550 Mailbox unavailable');
      err.responseCode = 550;
      err.response = '550 5.1.1 User unknown';
      throw err;
    });
    const failTime = new Date(Date.now() - 5_000);
    await db.saveJob(makeJob('job-smtp-fail', { scheduledAt: failTime.toISOString() }));
    await db.createScheduledEvent(makeEvent('evt-smtp-fail', 'job-smtp-fail', failTime));
    const failRes = await app.dispatchDueScheduledJobs({ allowWhenDisabled: true, retryBackoffMs: 60_000 });
    assert.strictEqual(failRes.failed, 1);
    assert.strictEqual(failRes.errors[0].classification, 'confirmed_failure');
    assert.ok(failRes.errors[0].attemptId, 'Failure entry should include attemptId');
    assert.strictEqual((await db.getJobById('job-smtp-fail')).status, 'Scheduled', 'Confirmed failure within retry budget should reschedule');

    // 7. Ambiguous SMTP outcome does NOT trigger automatic duplicate sending
    sendCalls = [];
    setMockTransport(async () => {
      const err = new Error('Connection reset after DATA');
      err.code = 'ECONNRESET';
      throw err;
    });
    const ambTime = new Date(Date.now() - 5_000);
    await db.saveJob(makeJob('job-amb', { scheduledAt: ambTime.toISOString() }));
    await db.createScheduledEvent(makeEvent('evt-amb', 'job-amb', ambTime));
    const ambRes1 = await app.dispatchDueScheduledJobs({ allowWhenDisabled: true });
    assert.strictEqual(ambRes1.failed, 1);
    assert.strictEqual(ambRes1.errors[0].classification, 'ambiguous');
    assert.strictEqual((await db.getJobById('job-amb')).status, 'Ambiguous');
    const callsAfterFirst = sendCalls.length;
    const ambRes2 = await app.dispatchDueScheduledJobs({ allowWhenDisabled: true });
    assert.strictEqual(ambRes2.dispatched, 0);
    assert.strictEqual(sendCalls.length, callsAfterFirst, 'Ambiguous outcome must not trigger automatic resend');

    // 8. Repeated cron invocations do NOT send duplicate emails
    sendCalls = [];
    setMockTransport(async () => ({ messageId: 'once-msg', response: '250 OK' }));
    const onceTime = new Date(Date.now() - 5_000);
    await db.saveJob(makeJob('job-once', { scheduledAt: onceTime.toISOString() }));
    await db.createScheduledEvent(makeEvent('evt-once', 'job-once', onceTime));
    const r1 = await app.dispatchDueScheduledJobs({ allowWhenDisabled: true });
    const r2 = await app.dispatchDueScheduledJobs({ allowWhenDisabled: true });
    const r3 = await app.dispatchDueScheduledJobs({ allowWhenDisabled: true });
    assert.strictEqual(r1.dispatched, 1);
    assert.strictEqual(r2.dispatched, 0);
    assert.strictEqual(r3.dispatched, 0);
    assert.strictEqual(sendCalls.length, 1, 'Repeated cron ticks must send email only once');

    // 9. Cancelled events are NOT dispatched
    sendCalls = [];
    setMockTransport(async () => ({ messageId: 'cancelled-msg', response: '250 OK' }));
    const cancelTime = new Date(Date.now() - 5_000);
    await db.saveJob(makeJob('job-cancelled', { status: 'Saved', scheduledAt: null }));
    await db.createScheduledEvent(makeEvent('evt-cancelled', 'job-cancelled', cancelTime, { status: 'cancelled' }));
    const cancelRes = await app.dispatchDueScheduledJobs({ allowWhenDisabled: true });
    assert.strictEqual(cancelRes.dispatched, 0);
    assert.strictEqual(sendCalls.length, 0, 'Cancelled event must not be dispatched');

    console.log('Scheduled dispatch tests: 9/9 passed');
  } finally {
    app.resetSmtpTransport();
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
