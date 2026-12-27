const assert = require('assert');
const { isolateTestStore } = require('../helpers/testStore');

isolateTestStore();
const TEST_APP_KEY = 'test-jf135-136-api-key-1234567890';
const TEST_CRON_SECRET = 'test-jf135-136-cron-secret-0987654321';
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = '';
process.env.APP_API_KEY = TEST_APP_KEY;
process.env.CRON_SECRET = TEST_CRON_SECRET;
process.env.SCHEDULER_ENABLED = 'false';

const app = require('../../server');
const { db, initDatabase } = require('../../db');

async function req(port, method, urlPath, body = null, useCron = false) {
  const headers = {
    Authorization: `Bearer ${useCron ? TEST_CRON_SECRET : TEST_APP_KEY}`
  };
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method,
    headers,
    body: body === null ? undefined : JSON.stringify(body)
  });
  let data = {};
  try { data = await res.json(); } catch {}
  return { status: res.status, data };
}

function makeJob(id, overrides = {}) {
  return {
    id,
    jobId: id,
    status: 'Saved',
    source: 'manual',
    recipient: 'hr@example.invalid',
    selectedProfileId: 'fullstack',
    selectedResumeFile: 'Lokesh_Khankari.pdf',
    parsed: {
      title: `Node.js Engineer ${id}`,
      company: `TestCo-${id}`,
      location: 'Pune',
      email: 'hr@example.invalid',
      raw: `Node.js Engineer ${id} at TestCo-${id} in Pune using Node.js and MongoDB.`
    },
    emailDraft: {
      subject: `Application for Node.js Engineer ${id}`,
      body: 'Hello team, please find my attached resume for review.'
    },
    ...overrides
  };
}

async function run() {
  await initDatabase();

  let smtpCalls = 0;
  let smtpImpl = async () => {
    smtpCalls++;
    return { messageId: `mock-msg-${smtpCalls}`, response: '250 2.0.0 OK' };
  };
  app.setSmtpTransportForTests({
    sendMail: (...args) => smtpImpl(...args)
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;

  let passed = 0;
  const check = async (name, fn) => {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  };

  try {
    console.log('--- JF-135: SMTP Crash Recovery Scenarios ---');

    await check('1. Crash before SMTP invocation recovers expired lease to pending', async () => {
      const jobId = 'jf135-pre-smtp';
      const eventId = 'evt-135-pre';
      await db.saveJob(makeJob(jobId, { status: 'Sending', scheduledAt: new Date(Date.now() - 60000).toISOString() }));
      await db.createScheduledEvent({
        eventId,
        jobId,
        scheduledAt: new Date(Date.now() - 60000).toISOString(),
        status: 'claimed',
        claimedBy: 'crashed-worker-1',
        leaseExpiresAt: new Date(Date.now() - 5000).toISOString()
      });
      await db.recoverExpiredScheduledEvents();
      const job = await db.getJobById(jobId);
      assert.strictEqual(job.status, 'Scheduled');
    });

    await check('2. Crash during SMTP (in_flight) marks ambiguous and appends history', async () => {
      const jobId = 'jf135-mid-smtp';
      const eventId = 'evt-135-mid';
      const attemptId = 'att-135-mid';
      await db.saveJob(makeJob(jobId, { status: 'Sending' }));
      await db.createScheduledEvent({
        eventId,
        jobId,
        scheduledAt: new Date(Date.now() - 60000).toISOString(),
        status: 'claimed',
        claimedBy: 'crashed-worker-2',
        leaseExpiresAt: new Date(Date.now() - 5000).toISOString()
      });
      await db.appendEmailAttemptOutcome({
        attemptId,
        jobId,
        idempotencyKey: 'idem-135-mid',
        recipient: 'hr@example.invalid',
        status: 'in_flight',
        eventId,
        startedAt: new Date(Date.now() - 60000).toISOString()
      });
      await db.recoverExpiredScheduledEvents();
      const job = await db.getJobById(jobId);
      const history = await db.getEmailAttempts(attemptId);
      assert.strictEqual(job.status, 'Ambiguous');
      assert.strictEqual(history.length, 2, 'Original in_flight record must be preserved (append-only)');
      assert.strictEqual(history[0].status, 'in_flight');
      assert.strictEqual(history[1].status, 'ambiguous');
    });

    await check('3. SMTP accepts then DB save fails -> recovery marks Email sent without resend', async () => {
      const jobId = 'jf135-accepted-crash';
      const eventId = 'evt-135-acc';
      const beforeCalls = smtpCalls;
      await db.saveJob(makeJob(jobId, { status: 'Sending' }));
      await db.createScheduledEvent({
        eventId,
        jobId,
        scheduledAt: new Date(Date.now() - 60000).toISOString(),
        status: 'claimed',
        claimedBy: 'crashed-worker-3',
        leaseExpiresAt: new Date(Date.now() - 5000).toISOString()
      });
      await db.appendEmailAttemptOutcome({
        attemptId: 'att-135-acc',
        jobId,
        idempotencyKey: 'idem-135-acc',
        recipient: 'hr@example.invalid',
        status: 'accepted_by_provider',
        providerMessageId: 'msg-accepted-135',
        eventId,
        completedAt: new Date().toISOString()
      });
      await db.recoverExpiredScheduledEvents();
      const job = await db.getJobById(jobId);
      assert.strictEqual(job.status, 'Email sent');
      assert.strictEqual(smtpCalls, beforeCalls, 'Must NOT resend an already-accepted email');
    });

    await check('4. Reconcile stale Sending/in_flight preserves append-only attempt history', async () => {
      const jobId = 'jf135-stale';
      const attemptId = 'att-135-stale';
      await db.saveJob(makeJob(jobId, {
        status: 'Sending',
        updatedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString()
      }));
      await db.appendEmailAttemptOutcome({
        attemptId,
        jobId,
        idempotencyKey: 'idem-135-stale',
        recipient: 'hr@example.invalid',
        status: 'in_flight',
        startedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString()
      });
      const res = await db.reconcileStuckJobs(5 * 60 * 1000);
      assert.ok(res.reconciledJobs >= 1);
      assert.ok(res.reconciledAttempts >= 1);
      const history = await db.getEmailAttempts(attemptId);
      assert.strictEqual(history.length, 2, 'reconcileStuckJobs must append outcome instead of mutating');
      assert.strictEqual(history[0].status, 'in_flight');
      assert.strictEqual(history[1].status, 'ambiguous');
      assert.strictEqual(history[1].failureClass, 'stale_in_flight_timeout');
    });

    await check('5. Confirmed SMTP failure retries bounded times then marks failed', async () => {
      const jobId = 'jf135-retry';
      const eventId = 'evt-135-retry';
      await db.saveJob(makeJob(jobId, { status: 'Sending' }));
      await db.createScheduledEvent({
        eventId,
        jobId,
        scheduledAt: new Date(Date.now() - 60000).toISOString(),
        status: 'claimed',
        claimedBy: 'worker-fail',
        retryCount: 2,
        leaseExpiresAt: new Date(Date.now() - 5000).toISOString()
      });
      await db.appendEmailAttemptOutcome({
        attemptId: 'att-135-retry',
        jobId,
        idempotencyKey: 'idem-135-retry',
        recipient: 'hr@example.invalid',
        status: 'confirmed_failure',
        error: '550 Rejected',
        eventId
      });
      await db.recoverExpiredScheduledEvents({ maxRetries: 2 });
      const job = await db.getJobById(jobId);
      assert.strictEqual(job.status, 'Schedule failed');
    });

    await check('6. Duplicate in_flight attempt for same idempotencyKey throws E11000', async () => {
      let threw11000 = false;
      try {
        await db.appendEmailAttemptOutcome({
          attemptId: 'att-dup-inflight-2',
          jobId: 'jf135-stale',
          idempotencyKey: 'idem-135-stale',
          recipient: 'hr@example.invalid',
          status: 'in_flight'
        });
      } catch (err) {
        threw11000 = err && err.code === 11000;
      }
      assert.strictEqual(threw11000, true, 'Duplicate in_flight attempt for same idempotencyKey must raise E11000');
    });

    console.log('--- JF-136: Send & Schedule Race Protection ---');

    await check('7. Two concurrent Send Now requests: only one succeeds, one rejected 409', async () => {
      const jobId = 'jf136-double-send';
      await db.saveJob(makeJob(jobId));
      const before = smtpCalls;
      smtpImpl = async () => {
        await new Promise(r => setTimeout(r, 80));
        smtpCalls++;
        return { messageId: `mock-race-${smtpCalls}`, response: '250 OK' };
      };
      const [r1, r2] = await Promise.all([
        req(port, 'POST', `/api/jobs/${jobId}/send`, {}),
        req(port, 'POST', `/api/jobs/${jobId}/send`, {})
      ]);
      const statuses = [r1.status, r2.status].sort();
      assert.deepStrictEqual(statuses, [200, 409], `Expected [200, 409], got ${JSON.stringify(statuses)}`);
      assert.strictEqual(smtpCalls - before, 1, 'SMTP must be called exactly once');
    });

    await check('8. Two concurrent Schedule requests: only one active ScheduledEvent created', async () => {
      const jobId = 'jf136-double-sched';
      await db.saveJob(makeJob(jobId));
      const futureIso = new Date(Date.now() + 3600000).toISOString();
      const [r1, r2] = await Promise.all([
        req(port, 'POST', `/api/jobs/${jobId}/schedule`, { scheduledAt: futureIso }),
        req(port, 'POST', `/api/jobs/${jobId}/schedule`, { scheduledAt: futureIso })
      ]);
      const statuses = [r1.status, r2.status].sort();
      assert.deepStrictEqual(statuses, [200, 409], `Expected [200, 409], got ${JSON.stringify(statuses)}`);
    });

    await check('9. Simultaneous Send Now and Schedule: exactly one wins', async () => {
      const jobId = 'jf136-send-vs-sched';
      await db.saveJob(makeJob(jobId));
      const futureIso = new Date(Date.now() + 3600000).toISOString();
      smtpImpl = async () => {
        await new Promise(r => setTimeout(r, 80));
        smtpCalls++;
        return { messageId: `mock-svs-${smtpCalls}`, response: '250 OK' };
      };
      const [sendRes, schedRes] = await Promise.all([
        req(port, 'POST', `/api/jobs/${jobId}/send`, {}),
        req(port, 'POST', `/api/jobs/${jobId}/schedule`, { scheduledAt: futureIso })
      ]);
      const statuses = [sendRes.status, schedRes.status].sort();
      assert.deepStrictEqual(statuses, [200, 409], `Expected [200, 409], got ${JSON.stringify(statuses)}`);
    });

    await check('10. Simultaneous Cron claim and Cancel: exactly one wins', async () => {
      const jobId = 'jf136-claim-vs-cancel';
      const eventId = 'evt-136-cvc';
      await db.saveJob(makeJob(jobId, { status: 'Scheduled', scheduledAt: new Date(Date.now() - 10000).toISOString() }));
      await db.createScheduledEvent({
        eventId,
        jobId,
        scheduledAt: new Date(Date.now() - 10000).toISOString(),
        status: 'pending'
      });
      const [claimRes, cancelRes] = await Promise.all([
        db.claimScheduledEvent(eventId, 'worker-race'),
        db.cancelPendingScheduledEvents(jobId)
      ]);
      const claimWon = Boolean(claimRes);
      const cancelWon = Number(cancelRes) > 0;
      assert.strictEqual(claimWon !== cancelWon, true, `Expected exactly one winner (claimWon=${claimWon}, cancelWon=${cancelWon})`);
    });

    await check('11. Simultaneous Schedule and Cancel leaves consistent state', async () => {
      const jobId = 'jf136-sched-vs-cancel';
      await db.saveJob(makeJob(jobId));
      const futureIso = new Date(Date.now() + 3600000).toISOString();
      await Promise.all([
        req(port, 'POST', `/api/jobs/${jobId}/schedule`, { scheduledAt: futureIso }),
        req(port, 'POST', `/api/jobs/${jobId}/status`, { status: 'Saved' })
      ]);
      const job = await db.getJobById(jobId);
      assert.ok(['Scheduled', 'Saved'].includes(job.status));
    });

    console.log(`\nJF-135 & JF-136 tests: ${passed}/11 PASSED`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
