/**
 * JF-144 Real Isolated MongoDB Integration Tests for JobSendLock.
 *
 * Fail-closed: requires JOBFLOW_MONGODB_TEST_URI pointing to an isolated
 * test/staging MongoDB database. NEVER falls back to MONGODB_URI or Production.
 *
 * Usage:
 *   $env:JOBFLOW_MONGODB_TEST_URI = "mongodb://127.0.0.1:27017/jobflow_jf144_test"
 *   node tests/integration/test-jf144-mongo.js
 */
const assert = require('assert');
const mongoose = require('mongoose');
const { configureJf144Dns, assertIntegrationDatabase, safeMongoErrorDetails } = require('../security/jf144-mongo-safety');

const TEST_URI = (process.env.JOBFLOW_MONGODB_TEST_URI || '').trim();
require('../helpers/mongo-test-safety').requireIsolatedMongoTest(TEST_URI, 'jobflow_jf144_test');
if (!TEST_URI) {
  console.error('BLOCKED: JOBFLOW_MONGODB_TEST_URI is not set. Refusing to connect to default or Production MongoDB.');
  process.exit(2);
}

try {
  assertIntegrationDatabase(TEST_URI);
} catch (err) {
  console.error(`BLOCKED: ${err.message}`);
  process.exit(2);
}

configureJf144Dns();
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = TEST_URI;
process.env.SCHEDULER_ENABLED = 'false';
process.env.DB_AUTO_MIGRATE = 'false';

const { db, initDatabase } = require('../../db');

async function run() {
  await initDatabase();

  const runId = `jf144m-${Date.now()}`;
  const createdJobIds = [];
  const cleanup = async () => {
    if (createdJobIds.length > 0) {
      await db.JobSendLock.deleteMany({ jobId: { $in: createdJobIds } }).catch(() => {});
      await db.EmailAttempt.deleteMany({ jobId: { $in: createdJobIds } }).catch(() => {});
      await db.Job.deleteMany({ jobId: { $in: createdJobIds } }).catch(() => {});
      await db.Application.deleteMany({ jobId: { $in: createdJobIds } }).catch(() => {});
    }
    await mongoose.disconnect().catch(() => {});
  };

  let passed = 0;
  const check = async (name, fn) => {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  };

  try {
    console.log('--- JF-144: Isolated MongoDB JobSendLock Integration Tests ---');

    await check('1. JobSendLock has unique jobId index and EmailAttempt omits uniq_attempt_inflight_job', async () => {
      const lockIndexes = await db.JobSendLock.collection.indexes();
      const jobIdIdx = lockIndexes.find(i => i.key && i.key.jobId === 1 && i.unique);
      assert.ok(jobIdIdx, 'Expected unique index on JobSendLock.jobId');

      const attemptIndexes = await db.EmailAttempt.collection.indexes();
      const badIdx = attemptIndexes.find(i => i.name === 'uniq_attempt_inflight_job');
      assert.ok(!badIdx, 'Incompatible uniq_attempt_inflight_job index must not exist in schema');
    });

    await check('2. Concurrent acquireJobSendLock allows exactly one winner across MongoDB', async () => {
      const jobId = `${runId}-concurrent`;
      createdJobIds.push(jobId);

      const [a, b] = await Promise.all([
        db.acquireJobSendLock(jobId, { ownerId: 'worker-A', eventId: 'evt-A', attemptId: 'att-A', leaseMs: 60000 }),
        db.acquireJobSendLock(jobId, { ownerId: 'worker-B', eventId: 'evt-B', attemptId: 'att-B', leaseMs: 60000 })
      ]);

      const winners = [a, b].filter(r => r.acquired);
      const losers = [a, b].filter(r => !r.acquired);
      assert.strictEqual(winners.length, 1, 'Exactly one worker must acquire the lock');
      assert.strictEqual(losers.length, 1, 'Second worker must be rejected');
      assert.strictEqual(winners[0].lock.fencingToken, 1);
    });

    await check('3. confirmed_failure releases lock and authorized retry succeeds with append-only EmailAttempt rows', async () => {
      const jobId = `${runId}-retry`;
      createdJobIds.push(jobId);

      // Attempt 1 acquires lock -> in_flight -> confirmed_failure -> lock free
      const first = await db.acquireJobSendLock(jobId, { ownerId: 'w1', eventId: 'evt-r1', attemptId: 'att-r1', leaseMs: 60000 });
      assert.strictEqual(first.acquired, true);
      await db.appendEmailAttemptOutcome({
        attemptId: 'att-r1',
        jobId,
        idempotencyKey: `${jobId}-k1`,
        eventId: 'evt-r1',
        recipient: 'hr@example.invalid',
        subject: 'Retry test',
        status: 'in_flight',
        startedAt: new Date()
      });
      await db.finishEmailAttempt('att-r1', {
        status: 'confirmed_failure',
        failureClass: 'provider_rejection',
        error: '421 Temporary failure'
      });
      const released = await db.transitionJobSendLock(jobId, 'w1', first.lock.fencingToken, 'confirmed_failure', { error: '421 Temporary failure' });
      assert.strictEqual(released.status, 'free');

      // Attempt 2 acquires fresh lock (fencingToken increments) and inserts second in_flight row without E11000
      const second = await db.acquireJobSendLock(jobId, { ownerId: 'w2', eventId: 'evt-r1', attemptId: 'att-r2', leaseMs: 60000 });
      assert.strictEqual(second.acquired, true);
      assert.strictEqual(second.lock.fencingToken, 2);
      await db.appendEmailAttemptOutcome({
        attemptId: 'att-r2',
        jobId,
        idempotencyKey: `${jobId}-k2`,
        eventId: 'evt-r1',
        recipient: 'hr@example.invalid',
        subject: 'Retry test',
        status: 'in_flight',
        startedAt: new Date()
      });
      await db.finishEmailAttempt('att-r2', {
        status: 'accepted_by_provider',
        providerMessageId: '<jf144-mongo-retry@example.invalid>'
      });
      const accepted = await db.transitionJobSendLock(jobId, 'w2', second.lock.fencingToken, 'accepted_by_provider', {
        providerMessageId: '<jf144-mongo-retry@example.invalid>'
      });
      assert.strictEqual(accepted.status, 'accepted');

      // Stale worker cannot mutate accepted lock
      const stale = await db.transitionJobSendLock(jobId, 'w1', 1, 'confirmed_failure');
      assert.strictEqual(stale, null);
    });

    await check('4. Expired locked JobSendLock transitions to ambiguous, never free', async () => {
      const jobId = `${runId}-expired`;
      createdJobIds.push(jobId);

      const acq = await db.acquireJobSendLock(jobId, { ownerId: 'w-exp', eventId: 'evt-exp', attemptId: 'att-exp', leaseMs: -1000 });
      assert.strictEqual(acq.acquired, true);

      const stolen = await db.acquireJobSendLock(jobId, { ownerId: 'w-steal', eventId: 'evt-steal', attemptId: 'att-steal', leaseMs: 60000 });
      assert.strictEqual(stolen.acquired, false);

      await db.recoverExpiredJobSendLocks();
      const lock = await db.getJobSendLock(jobId);
      assert.strictEqual(lock.status, 'ambiguous');
      assert.strictEqual(lock.lastOutcome, 'worker_lease_expired');
    });

    console.log(`\nALL ${passed}/4 JF-144 ISOLATED MONGODB TESTS PASSED`);
  } finally {
    await cleanup();
  }
}

run().catch(err => {
  console.error(JSON.stringify({ event: 'jf144_mongo_test_failed', ...safeMongoErrorDetails(err, 'integration_test') }));
  process.exit(1);
});
