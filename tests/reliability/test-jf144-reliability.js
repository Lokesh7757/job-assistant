const assert = require('assert');
const { isolateTestStore } = require('../helpers/testStore');

isolateTestStore();
const TEST_APP_KEY = 'test-jf144-api-key-1234567890';
const TEST_CRON_SECRET = 'test-jf144-cron-secret-0987654321';
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = '';
process.env.APP_API_KEY = TEST_APP_KEY;
process.env.CRON_SECRET = TEST_CRON_SECRET;
process.env.SCHEDULER_ENABLED = 'false';

const app = require('../../server');
const { db, initDatabase } = require('../../db');
const { inspectAndEnsureConcurrencyIndexes } = require('../../migrations/add-concurrency-indexes');

function makeJob(id, overrides = {}) {
  return {
    id,
    jobId: id,
    status: 'Scheduled',
    source: 'manual',
    recipient: 'hr@example.invalid',
    selectedProfileId: 'fullstack',
    selectedResumeFile: 'Lokesh_Khankari.pdf',
    parsed: {
      title: `Backend Engineer ${id}`,
      company: `TestCo-${id}`,
      location: 'Pune',
      email: 'hr@example.invalid',
      raw: `Backend Engineer ${id} at TestCo-${id} in Pune using Node.js and MongoDB.`
    },
    emailDraft: {
      subject: `Application for Backend Engineer ${id}`,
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
    return { messageId: `<jf144-msg-${smtpCalls}@example.invalid>`, response: '250 2.0.0 OK' };
  };
  app.setSmtpTransportForTests({
    sendMail: (...args) => smtpImpl(...args)
  });

  let passed = 0;
  const check = async (name, fn) => {
    smtpCalls = 0;
    smtpImpl = async () => {
      smtpCalls++;
      return { messageId: `<jf144-msg-${smtpCalls}@example.invalid>`, response: '250 2.0.0 OK' };
    };
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  };

  console.log('--- JF-144: Reliability & Idempotency Regression Suite ---');

  await check('1. accepted_by_provider on another eventId/key blocks send and syncs job + application', async () => {
    const jobId = 'jf144-job-accepted';
    const job = makeJob(jobId, { status: 'Scheduled', scheduledAt: new Date().toISOString() });
    await db.saveJob(job);
    await db.appendEmailAttemptOutcome({
      attemptId: 'att-acc-1',
      jobId,
      idempotencyKey: 'key-old-event-1',
      eventId: 'evt-old-1',
      recipient: 'hr@example.invalid',
      subject: job.emailDraft.subject,
      status: 'accepted_by_provider',
      providerMessageId: '<already-sent-1@example.invalid>',
      startedAt: new Date(Date.now() - 60000),
      completedAt: new Date(Date.now() - 50000)
    });

    const result = await app.sendEmailForJob(job, {
      eventId: 'evt-new-2',
      attemptNumber: 1,
      clientNonce: 'manual-retry-nonce'
    });

    assert.strictEqual(smtpCalls, 0, 'SMTP must not be called when accepted_by_provider already exists for jobId');
    assert.strictEqual(result.alreadyDelivered, true);
    assert.strictEqual(result.info.messageId, '<already-sent-1@example.invalid>');
    const savedJob = await db.getJobById(jobId);
    assert.strictEqual(savedJob.status, 'Email sent');
    assert.strictEqual(savedJob.messageId, '<already-sent-1@example.invalid>');
    const apps = (await db.getAllApplications()).filter(a => a.jobId === jobId && a.status === 'Email sent');
    assert.strictEqual(apps.length, 1, 'Expected exactly one Email sent application record');
  });

  await check('2. ambiguous attempt on another eventId/key blocks send', async () => {
    const jobId = 'jf144-job-ambiguous';
    const job = makeJob(jobId, { status: 'Scheduled' });
    await db.saveJob(job);
    await db.appendEmailAttemptOutcome({
      attemptId: 'att-amb-1',
      jobId,
      idempotencyKey: 'key-amb-1',
      eventId: 'evt-amb-1',
      recipient: 'hr@example.invalid',
      subject: job.emailDraft.subject,
      status: 'ambiguous',
      failureClass: 'ambiguous_transport_outcome',
      error: 'Socket closed before response',
      startedAt: new Date(Date.now() - 60000),
      completedAt: new Date(Date.now() - 50000)
    });

    await assert.rejects(
      () => app.sendEmailForJob(job, { eventId: 'evt-amb-2', attemptNumber: 2, authorizedRetry: true }),
      /ambiguous/i
    );
    assert.strictEqual(smtpCalls, 0, 'SMTP must not be called when an ambiguous attempt exists for jobId');
  });

  await check('3. unresolved in_flight attempt blocks competing send and local duplicate in_flight', async () => {
    const jobId = 'jf144-job-inflight';
    const job = makeJob(jobId, { status: 'Sending' });
    await db.saveJob(job);
    await db.appendEmailAttemptOutcome({
      attemptId: 'att-inf-1',
      jobId,
      idempotencyKey: 'key-inf-1',
      eventId: 'evt-inf-1',
      recipient: 'hr@example.invalid',
      subject: job.emailDraft.subject,
      status: 'in_flight',
      startedAt: new Date(Date.now() - 60000)
    });

    await assert.rejects(
      () => db.appendEmailAttemptOutcome({
        attemptId: 'att-inf-2',
        jobId,
        idempotencyKey: 'key-inf-2',
        eventId: 'evt-inf-2',
        recipient: 'hr@example.invalid',
        subject: job.emailDraft.subject,
        status: 'in_flight',
        startedAt: new Date()
      }),
      err => err && err.code === 11000
    );

    await assert.rejects(
      () => app.sendEmailForJob(job, { eventId: 'evt-inf-2', attemptNumber: 1 }),
      /in progress|unresolved/i
    );
    assert.strictEqual(smtpCalls, 0, 'SMTP must not be called while an in_flight attempt is active');
  });

  await check('4. expired lease with unresolved in_flight attempt resolves to ambiguous (never confirmed_failure)', async () => {
    const jobId = 'jf144-job-expired-inflight';
    const eventId = 'evt-exp-inf-1';
    const job = makeJob(jobId, { status: 'Sending' });
    await db.saveJob(job);
    await db.createScheduledEvent({
      eventId,
      jobId,
      scheduledAt: new Date(Date.now() - 120000),
      status: 'claimed',
      claimedBy: 'dead-worker-1',
      claimedAt: new Date(Date.now() - 120000),
      leaseExpiresAt: new Date(Date.now() - 1000),
      retryCount: 0,
      payload: { recipient: 'hr@example.invalid' }
    });
    await db.appendEmailAttemptOutcome({
      attemptId: 'att-exp-inf-1',
      jobId,
      idempotencyKey: 'key-exp-inf-1',
      eventId,
      recipient: 'hr@example.invalid',
      subject: job.emailDraft.subject,
      status: 'in_flight',
      startedAt: new Date(Date.now() - 120000)
    });

    const recovered = await db.recoverExpiredScheduledEvents({ maxRetries: 2 });
    assert.ok(recovered >= 1, 'Expected expired event to be recovered');

    const latest = await db.findLatestAttempt('att-exp-inf-1');
    assert.strictEqual(latest.status, 'ambiguous', 'Expired in_flight must become ambiguous');
    assert.strictEqual(latest.failureClass, 'worker_lease_expired');
    assert.notStrictEqual(latest.status, 'confirmed_failure');

    const recoveredJob = await db.getJobById(jobId);
    assert.strictEqual(recoveredJob.status, 'Ambiguous');
    assert.strictEqual(smtpCalls, 0);
  });

  await check('5. recovery inspects ALL latest attempts for jobId across different eventIds', async () => {
    const jobId = 'jf144-job-cross-event';
    const expiredEventId = 'evt-cross-new-2';
    const job = makeJob(jobId, { status: 'Sending' });
    await db.saveJob(job);
    await db.createScheduledEvent({
      eventId: expiredEventId,
      jobId,
      scheduledAt: new Date(Date.now() - 120000),
      status: 'claimed',
      claimedBy: 'dead-worker-2',
      claimedAt: new Date(Date.now() - 120000),
      leaseExpiresAt: new Date(Date.now() - 1000),
      retryCount: 0,
      payload: { recipient: 'hr@example.invalid' }
    });
    await db.appendEmailAttemptOutcome({
      attemptId: 'att-cross-old-1',
      jobId,
      idempotencyKey: 'key-cross-old-1',
      eventId: 'evt-cross-old-1',
      recipient: 'hr@example.invalid',
      subject: job.emailDraft.subject,
      status: 'accepted_by_provider',
      providerMessageId: '<cross-msg-1@example.invalid>',
      startedAt: new Date(Date.now() - 180000),
      completedAt: new Date(Date.now() - 170000)
    });

    await db.recoverExpiredScheduledEvents({ maxRetries: 2 });

    const recoveredJob = await db.getJobById(jobId);
    assert.strictEqual(recoveredJob.status, 'Email sent');
    assert.strictEqual(recoveredJob.messageId, '<cross-msg-1@example.invalid>');
    const due = await db.getDueScheduledEvents();
    assert.ok(!due.some(e => e.eventId === expiredEventId), 'Expired event must not be requeued as pending');
    const apps = (await db.getAllApplications()).filter(a => a.jobId === jobId && a.status === 'Email sent');
    assert.strictEqual(apps.length, 1, 'Expected exactly one Email sent application record');
  });

  await check('6. finishEmailAttempt is race-safe and rejects duplicate terminal transitions', async () => {
    const jobId = 'jf144-job-finish-race';
    await db.appendEmailAttemptOutcome({
      attemptId: 'att-race-1',
      jobId,
      idempotencyKey: 'key-race-1',
      eventId: 'evt-race-1',
      recipient: 'hr@example.invalid',
      subject: 'Race test',
      status: 'in_flight',
      startedAt: new Date()
    });

    const first = await db.finishEmailAttempt('att-race-1', {
      status: 'accepted_by_provider',
      providerMessageId: '<winner@example.invalid>'
    });
    assert.ok(first && first.status === 'accepted_by_provider');

    const second = await db.finishEmailAttempt('att-race-1', {
      status: 'confirmed_failure',
      error: 'Late losing worker error'
    });
    assert.strictEqual(second, null, 'Second terminal transition must return null');

    const history = await db.getEmailAttempts('att-race-1');
    assert.strictEqual(history.length, 2, 'Append-only history should contain only in_flight and accepted_by_provider');
    assert.strictEqual(history[1].status, 'accepted_by_provider');
  });

  await check('7. sendEmailForJob rechecks ownsScheduledEvent before creating in_flight attempt', async () => {
    const jobId = 'jf144-job-ownership';
    const eventId = 'evt-own-1';
    const job = makeJob(jobId, { status: 'Sending' });
    await db.saveJob(job);
    await db.createScheduledEvent({
      eventId,
      jobId,
      scheduledAt: new Date(Date.now() - 5000),
      status: 'claimed',
      claimedBy: 'winner-worker',
      claimedAt: new Date(),
      leaseExpiresAt: new Date(Date.now() + 60000),
      retryCount: 0,
      payload: { recipient: 'hr@example.invalid' }
    });

    await assert.rejects(
      () => app.sendEmailForJob(job, { eventId, workerId: 'stale-worker', attemptNumber: 1 }),
      /ownership lost/i
    );

    assert.strictEqual(smtpCalls, 0, 'SMTP must not be called when ownership is lost');
    const attempts = await db.getEmailAttemptsForJob(jobId);
    assert.strictEqual(attempts.length, 0, 'No in_flight attempt should be created when ownership is lost');
  });

  await check('8. confirmed_failure bounded retry still works without false in_flight rejection', async () => {
    const jobId = 'jf144-job-confirmed-retry';
    const eventId = 'evt-retry-1';
    const job = makeJob(jobId, { status: 'Scheduled', scheduledAt: new Date().toISOString() });
    await db.saveJob(job);
    await db.appendEmailAttemptOutcome({
      attemptId: 'att-retry-1',
      jobId,
      idempotencyKey: 'key-retry-1',
      eventId,
      recipient: 'hr@example.invalid',
      subject: job.emailDraft.subject,
      status: 'in_flight',
      startedAt: new Date(Date.now() - 60000)
    });
    await db.finishEmailAttempt('att-retry-1', {
      status: 'confirmed_failure',
      failureClass: 'provider_rejection',
      error: '421 Temporary service unavailable'
    });

    const result = await app.sendEmailForJob(job, {
      eventId,
      attemptNumber: 2,
      authorizedRetry: true
    });
    assert.strictEqual(smtpCalls, 1, 'Authorized retry after confirmed_failure should send once');
    assert.ok(result.info.messageId);
    const savedJob = await db.getJobById(jobId);
    assert.strictEqual(savedJob.status, 'Email sent');
  });

  await check('9. two concurrent workers cannot send the same job simultaneously', async () => {
    const jobId = 'jf144-job-concurrent';
    const jobA = makeJob(jobId, { status: 'Scheduled' });
    const jobB = makeJob(jobId, { status: 'Scheduled' });
    await db.saveJob(jobA);

    smtpImpl = async () => {
      smtpCalls++;
      await new Promise(resolve => setTimeout(resolve, 40));
      return { messageId: `<concurrent-${smtpCalls}@example.invalid>`, response: '250 2.0.0 OK' };
    };

    const outcomes = await Promise.allSettled([
      app.sendEmailForJob(jobA, { clientNonce: 'worker-a' }),
      app.sendEmailForJob(jobB, { clientNonce: 'worker-b' })
    ]);

    const fulfilled = outcomes.filter(o => o.status === 'fulfilled');
    const rejected = outcomes.filter(o => o.status === 'rejected');
    assert.strictEqual(smtpCalls, 1, `Expected exactly 1 SMTP call, got ${smtpCalls}`);
    assert.strictEqual(fulfilled.length, 1, 'Exactly one worker should succeed');
    assert.strictEqual(rejected.length, 1, 'Competing worker must be rejected');
  });

  await check('10. migration dry-run omits incompatible uniq_attempt_inflight_job index', async () => {
    let createIndexCalled = false;
    const mockDb = {
      collection() {
        return {
          aggregate() {
            return { async toArray() { return []; } };
          },
          async createIndex() {
            createIndexCalled = true;
          }
        };
      }
    };

    const report = await inspectAndEnsureConcurrencyIndexes(mockDb, { dryRun: true });
    assert.strictEqual(createIndexCalled, false, 'Dry run must never call createIndex');
    assert.strictEqual(report.conflicts.emailAttemptJobs, undefined, 'emailAttemptJobs conflict check should be removed');
    assert.ok(!report.indexesSkipped.some(s => s.name === 'uniq_attempt_inflight_job'), 'uniq_attempt_inflight_job must be removed from migration');
    assert.ok(!report.indexesCreated.some(s => s === 'uniq_attempt_inflight_job'), 'uniq_attempt_inflight_job must not be created');
  });

  await check('11. send lock: confirmed_failure releases lock to free and authorized retry increments fencingToken', async () => {
    const jobId = 'jf144-lock-retry';
    const job = makeJob(jobId, { status: 'Scheduled', scheduledAt: new Date().toISOString() });
    await db.saveJob(job);

    smtpImpl = async () => {
      smtpCalls++;
      const err = new Error('421 Try again later');
      err.responseCode = 421;
      err.response = '421 4.7.0 Temporary failure';
      throw err;
    };
    await assert.rejects(
      () => app.sendEmailForJob(job, { eventId: 'evt-lock-r1', attemptNumber: 1 }),
      /421/
    );

    const lockAfterFail = await db.getJobSendLock(jobId);
    assert.strictEqual(lockAfterFail.status, 'free', 'confirmed_failure must release lock to free');
    assert.strictEqual(lockAfterFail.fencingToken, 1);
    assert.strictEqual(lockAfterFail.lastOutcome, 'confirmed_failure');

    smtpCalls = 0;
    smtpImpl = async () => {
      smtpCalls++;
      return { messageId: '<lock-retry-ok@example.invalid>', response: '250 2.0.0 OK' };
    };
    const retryRes = await app.sendEmailForJob(job, { eventId: 'evt-lock-r1', attemptNumber: 2, authorizedRetry: true });
    assert.strictEqual(smtpCalls, 1);
    assert.strictEqual(retryRes.info.messageId, '<lock-retry-ok@example.invalid>');

    const lockAfterSuccess = await db.getJobSendLock(jobId);
    assert.strictEqual(lockAfterSuccess.status, 'accepted');
    assert.strictEqual(lockAfterSuccess.fencingToken, 2, 'fencingToken must increment monotonically on retry');

    const history = await db.getEmailAttemptsForJob(jobId);
    assert.ok(history.some(a => a.status === 'in_flight'), 'Original in_flight history row must remain intact');
    assert.ok(history.some(a => a.status === 'confirmed_failure'), 'Original confirmed_failure history row must remain intact');
    assert.ok(history.some(a => a.status === 'accepted_by_provider'), 'Retry accepted_by_provider row must exist');
  });

  await check('12. send lock: two concurrent workers with DIFFERENT eventIds for same jobId', async () => {
    const jobId = 'jf144-lock-diff-events';
    const job = makeJob(jobId, { status: 'Scheduled' });
    await db.saveJob(job);

    // Direct atomic lock race with two distinct eventIds for the same jobId
    const [acqA, acqB] = await Promise.all([
      db.acquireJobSendLock(jobId, { ownerId: 'worker-A', eventId: 'evt-diff-A', attemptId: 'att-diff-A', leaseMs: 60000 }),
      db.acquireJobSendLock(jobId, { ownerId: 'worker-B', eventId: 'evt-diff-B', attemptId: 'att-diff-B', leaseMs: 60000 })
    ]);
    assert.strictEqual([acqA, acqB].filter(r => r.acquired).length, 1, 'Exactly one eventId may acquire the JobSendLock');
    assert.strictEqual([acqA, acqB].filter(r => !r.acquired).length, 1, 'Competing eventId must be rejected');

    // Release winning lock before verifying end-to-end sendEmailForJob concurrency across scheduled + manual paths
    const winner = acqA.acquired ? acqA.lock : acqB.lock;
    await db.transitionJobSendLock(jobId, winner.ownerId, winner.fencingToken, 'release_before_smtp');

    await db.createScheduledEvent({
      eventId: 'evt-diff-sched-1',
      jobId,
      scheduledAt: new Date(Date.now() - 1000),
      status: 'claimed',
      claimedBy: 'worker-sched',
      claimedAt: new Date(),
      leaseExpiresAt: new Date(Date.now() + 60000),
      retryCount: 0,
      payload: { recipient: 'hr@example.invalid' }
    });

    smtpImpl = async () => {
      smtpCalls++;
      await new Promise(resolve => setTimeout(resolve, 40));
      return { messageId: `<diff-evt-${smtpCalls}@example.invalid>`, response: '250 2.0.0 OK' };
    };

    const outcomes = await Promise.allSettled([
      app.sendEmailForJob(job, { eventId: 'evt-diff-sched-1', attemptNumber: 1, workerId: 'worker-sched' }),
      app.sendEmailForJob(job, { clientNonce: 'worker-manual-diff' })
    ]);

    assert.strictEqual(smtpCalls, 1, 'Only one worker may invoke SMTP for the same jobId');
    assert.strictEqual(outcomes.filter(o => o.status === 'fulfilled').length, 1);
    assert.strictEqual(outcomes.filter(o => o.status === 'rejected').length, 1);
    const lock = await db.getJobSendLock(jobId);
    assert.strictEqual(lock.status, 'accepted');
    assert.strictEqual(lock.fencingToken, 2, 'fencingToken must monotonically advance from 1 to 2');
  });

  await check('13. send lock: expired lock while original worker is executing is NEVER stolen or freed', async () => {
    const jobId = 'jf144-lock-expired-exec';
    const job = makeJob(jobId, { status: 'Sending' });
    await db.saveJob(job);

    const acq = await db.acquireJobSendLock(jobId, {
      ownerId: 'slow-worker-1',
      eventId: 'evt-slow-1',
      attemptId: 'att-slow-1',
      leaseMs: -1000
    });
    assert.strictEqual(acq.acquired, true);

    const stealAttempt = await db.acquireJobSendLock(jobId, {
      ownerId: 'fast-worker-2',
      eventId: 'evt-fast-2',
      attemptId: 'att-fast-2',
      leaseMs: 60000
    });
    assert.strictEqual(stealAttempt.acquired, false, 'Expired unresolved lock must never be auto-stolen');

    await db.recoverExpiredJobSendLocks();
    const lockAfterRecovery = await db.getJobSendLock(jobId);
    assert.strictEqual(lockAfterRecovery.status, 'ambiguous', 'Expired unresolved lock must transition to ambiguous, never free');
    assert.strictEqual(lockAfterRecovery.lastOutcome, 'worker_lease_expired');

    const retryAfterRecovery = await db.acquireJobSendLock(jobId, {
      ownerId: 'worker-3',
      eventId: 'evt-3',
      attemptId: 'att-3',
      leaseMs: 60000
    });
    assert.strictEqual(retryAfterRecovery.acquired, false, 'Ambiguous lock must block new acquisitions');
  });

  await check('14. send lock: stale worker cannot release or mutate a newer worker lock', async () => {
    const jobId = 'jf144-lock-fencing';
    const first = await db.acquireJobSendLock(jobId, { ownerId: 'worker-1', leaseMs: 60000 });
    assert.strictEqual(first.acquired, true);
    assert.strictEqual(first.lock.fencingToken, 1);

    const released = await db.transitionJobSendLock(jobId, 'worker-1', first.lock.fencingToken, 'confirmed_failure', { error: '421 fail' });
    assert.strictEqual(released.status, 'free');

    const second = await db.acquireJobSendLock(jobId, { ownerId: 'worker-2', leaseMs: 60000 });
    assert.strictEqual(second.acquired, true);
    assert.strictEqual(second.lock.fencingToken, 2);

    const staleReleaseWrongOwner = await db.transitionJobSendLock(jobId, 'worker-1', 1, 'confirmed_failure');
    assert.strictEqual(staleReleaseWrongOwner, null, 'Stale owner with old token must be rejected');

    const staleReleaseOldToken = await db.transitionJobSendLock(jobId, 'worker-2', 1, 'confirmed_failure');
    assert.strictEqual(staleReleaseOldToken, null, 'Outdated fencingToken must be rejected even with matching ownerId');

    const currentLock = await db.getJobSendLock(jobId);
    assert.strictEqual(currentLock.status, 'locked');
    assert.strictEqual(currentLock.ownerId, 'worker-2');
    assert.strictEqual(currentLock.fencingToken, 2);
  });

  await check('15. send lock: SMTP accepted but DB outcome recording interrupted recovers to accepted', async () => {
    const jobId = 'jf144-lock-accepted-crash';
    const job = makeJob(jobId, { status: 'Sending' });
    await db.saveJob(job);
    const acq = await db.acquireJobSendLock(jobId, {
      ownerId: 'crashed-worker',
      eventId: 'evt-crash-acc',
      attemptId: 'att-crash-acc',
      leaseMs: -1000
    });
    assert.strictEqual(acq.acquired, true);
    await db.appendEmailAttemptOutcome({
      attemptId: 'att-crash-acc',
      jobId,
      idempotencyKey: 'key-crash-acc',
      eventId: 'evt-crash-acc',
      recipient: 'hr@example.invalid',
      subject: job.emailDraft.subject,
      status: 'accepted_by_provider',
      providerMessageId: '<crashed-after-smtp@example.invalid>',
      startedAt: new Date(Date.now() - 10000),
      completedAt: new Date(Date.now() - 9000)
    });

    const recovered = await db.recoverExpiredJobSendLocks();
    assert.ok(recovered >= 1);
    const lock = await db.getJobSendLock(jobId);
    assert.strictEqual(lock.status, 'accepted');
    assert.strictEqual(lock.providerMessageId, '<crashed-after-smtp@example.invalid>');
    const savedJob = await db.getJobById(jobId);
    assert.strictEqual(savedJob.status, 'Email sent');
    const apps = (await db.getAllApplications()).filter(a => a.jobId === jobId && a.status === 'Email sent');
    assert.strictEqual(apps.length, 1);
  });

  await check('16. send lock: ambiguous attempt blocks new manual send', async () => {
    const jobId = 'jf144-lock-amb-manual';
    const job = makeJob(jobId, { status: 'Ambiguous' });
    await db.saveJob(job);
    const acq = await db.acquireJobSendLock(jobId, { ownerId: 'w-amb', attemptId: 'att-amb-m', leaseMs: 60000 });
    assert.strictEqual(acq.acquired, true);
    await db.transitionJobSendLock(jobId, 'w-amb', acq.lock.fencingToken, 'ambiguous', { error: 'ECONNRESET after DATA' });

    await assert.rejects(
      () => app.sendEmailForJob(job, { clientNonce: 'manual-after-amb' }),
      /ambiguous/i
    );
    assert.strictEqual(smtpCalls, 0);
  });

  await check('17. send lock: accepted lock blocks new scheduled event without resending', async () => {
    const jobId = 'jf144-lock-acc-sched';
    const job = makeJob(jobId, { status: 'Scheduled' });
    await db.saveJob(job);
    const acq = await db.acquireJobSendLock(jobId, { ownerId: 'w-acc', attemptId: 'att-acc-s', leaseMs: 60000 });
    assert.strictEqual(acq.acquired, true);
    await db.transitionJobSendLock(jobId, 'w-acc', acq.lock.fencingToken, 'accepted_by_provider', {
      providerMessageId: '<already-accepted-lock@example.invalid>'
    });

    const result = await app.sendEmailForJob(job, { eventId: 'evt-new-after-lock', attemptNumber: 1 });
    assert.strictEqual(result.alreadyDelivered, true);
    assert.strictEqual(result.info.messageId, '<already-accepted-lock@example.invalid>');
    assert.strictEqual(smtpCalls, 0);
  });

  console.log(`\nALL ${passed}/17 JF-144 RELIABILITY & SEND-LOCK TESTS PASSED`);
}

run().catch(err => {
  console.error('JF-144 TEST FAILED:', err);
  process.exit(1);
});
