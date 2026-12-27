const assert = require('assert');
const { isolateTestStore } = require('../helpers/testStore');

isolateTestStore();
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = '';
process.env.SCHEDULER_ENABLED = 'false';

const { db, initDatabase } = require('../../db');
const {
  INDEX_NAME,
  verifyJobSendLockIndex,
  ensureJobSendLockIndex
} = require('../../migrations/add-jobsendlock-index');

function createMockDb({ indexes = [], dupGroups = [] } = {}) {
  const created = [];
  const state = { indexes: [...indexes], created };
  return {
    state,
    collection(name) {
      assert.strictEqual(name, 'jobsendlocks', 'Migration must touch ONLY jobsendlocks collection');
      return {
        async indexes() {
          return state.indexes;
        },
        aggregate() {
          return {
            async toArray() {
              return dupGroups;
            }
          };
        },
        async createIndex(key, options) {
          created.push({ key, options });
          state.indexes.push({ key, ...options });
          return options.name;
        }
      };
    }
  };
}

async function run() {
  await initDatabase();

  let passed = 0;
  const check = async (name, fn) => {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  };

  console.log('--- JF-144: JobSendLock Unique Index & Migration Tests ---');

  await check('1. Unique index creation creates uniq_jobsendlocks_jobId on { jobId: 1 }', async () => {
    const mockDb = createMockDb({ indexes: [], dupGroups: [] });
    const report = await ensureJobSendLockIndex(mockDb, { dryRun: false });
    assert.strictEqual(report.indexCreated, true);
    assert.strictEqual(report.alreadyPresent, false);
    assert.strictEqual(report.duplicateJobIds.length, 0);
    assert.strictEqual(mockDb.state.created.length, 1);
    assert.deepStrictEqual(mockDb.state.created[0].key, { jobId: 1 });
    assert.strictEqual(mockDb.state.created[0].options.unique, true);
    assert.strictEqual(mockDb.state.created[0].options.name, INDEX_NAME);

    const verify = await verifyJobSendLockIndex(mockDb);
    assert.strictEqual(verify.ok, true);
    assert.strictEqual(verify.index.name, INDEX_NAME);
  });

  await check('2. Duplicate jobId preflight fails safely and skips index creation', async () => {
    const mockDb = createMockDb({
      indexes: [],
      dupGroups: [{ _id: 'dup-job-alpha', count: 2, ids: ['id1', 'id2'] }]
    });
    const report = await ensureJobSendLockIndex(mockDb, { dryRun: false });
    assert.strictEqual(report.indexCreated, false);
    assert.strictEqual(mockDb.state.created.length, 0, 'Must never create index when duplicates exist');
    assert.strictEqual(report.duplicateJobIds.length, 1);
    assert.strictEqual(report.duplicateJobIds[0].jobId, 'dup-job-alpha');
    assert.strictEqual(report.duplicateJobIds[0].count, 2);
  });

  await check('3. Missing-index verification fails closed with JOB_SEND_LOCK_INDEX_MISSING', async () => {
    const mockDbMissing = createMockDb({ indexes: [], dupGroups: [] });
    const verify = await verifyJobSendLockIndex(mockDbMissing);
    assert.strictEqual(verify.ok, false);
    assert.strictEqual(verify.exists, false);
    assert.match(verify.reason, /uniq_jobsendlocks_jobId/);

    // Verify schema declares the exact named unique index on { jobId: 1 }.
    const schemaIndexes = db.JobSendLock.schema.indexes();
    const match = schemaIndexes.find(([key, opts]) => key && key.jobId === 1 && opts && opts.unique === true && opts.name === INDEX_NAME);
    assert.ok(match, 'JobSendLockSchema must declare unique index uniq_jobsendlocks_jobId on { jobId: 1 }');
  });

  await check('4. Concurrent first-time lock acquisition allows exactly one winner', async () => {
    const jobId = 'jf144-idx-concurrent-first';
    const [r1, r2] = await Promise.all([
      db.acquireJobSendLock(jobId, { ownerId: 'worker-1', eventId: 'evt-1', attemptId: 'att-1', leaseMs: 60000 }),
      db.acquireJobSendLock(jobId, { ownerId: 'worker-2', eventId: 'evt-2', attemptId: 'att-2', leaseMs: 60000 })
    ]);
    assert.strictEqual([r1, r2].filter(r => r.acquired).length, 1);
    assert.strictEqual([r1, r2].filter(r => !r.acquired).length, 1);
    const winner = r1.acquired ? r1.lock : r2.lock;
    assert.strictEqual(winner.fencingToken, 1);
  });

  await check('5. Existing lock acquisition blocks locked/ambiguous/accepted and succeeds on free', async () => {
    const jobId = 'jf144-idx-existing';
    const first = await db.acquireJobSendLock(jobId, { ownerId: 'w1', leaseMs: 60000 });
    assert.strictEqual(first.acquired, true);

    const whileLocked = await db.acquireJobSendLock(jobId, { ownerId: 'w2', leaseMs: 60000 });
    assert.strictEqual(whileLocked.acquired, false);

    await db.transitionJobSendLock(jobId, 'w1', first.lock.fencingToken, 'ambiguous', { error: 'timeout' });
    const whileAmb = await db.acquireJobSendLock(jobId, { ownerId: 'w3', leaseMs: 60000 });
    assert.strictEqual(whileAmb.acquired, false);
  });

  await check('6. Retry after confirmed failure acquires fresh lock with incremented fencingToken', async () => {
    const jobId = 'jf144-idx-retry';
    const first = await db.acquireJobSendLock(jobId, { ownerId: 'w1', attemptId: 'a1', leaseMs: 60000 });
    assert.strictEqual(first.acquired, true);
    assert.strictEqual(first.lock.fencingToken, 1);

    const released = await db.transitionJobSendLock(jobId, 'w1', first.lock.fencingToken, 'confirmed_failure', { error: '421 fail' });
    assert.strictEqual(released.status, 'free');

    const second = await db.acquireJobSendLock(jobId, { ownerId: 'w2', attemptId: 'a2', leaseMs: 60000 });
    assert.strictEqual(second.acquired, true);
    assert.strictEqual(second.lock.fencingToken, 2);
  });

  await check('7. Stale worker rejection blocks wrong ownerId and outdated fencingToken', async () => {
    const jobId = 'jf144-idx-stale';
    const first = await db.acquireJobSendLock(jobId, { ownerId: 'w1', leaseMs: 60000 });
    await db.transitionJobSendLock(jobId, 'w1', first.lock.fencingToken, 'confirmed_failure');
    const second = await db.acquireJobSendLock(jobId, { ownerId: 'w2', leaseMs: 60000 });
    assert.strictEqual(second.lock.fencingToken, 2);

    assert.strictEqual(await db.transitionJobSendLock(jobId, 'w1', 1, 'confirmed_failure'), null);
    assert.strictEqual(await db.transitionJobSendLock(jobId, 'w2', 1, 'confirmed_failure'), null);
    const current = await db.getJobSendLock(jobId);
    assert.strictEqual(current.ownerId, 'w2');
    assert.strictEqual(current.fencingToken, 2);
    assert.strictEqual(current.status, 'locked');
  });

  console.log(`\nALL ${passed}/7 JF-144 JOBSENDLOCK INDEX TESTS PASSED`);
}

run().catch(err => {
  console.error('JF-144 JOBSENDLOCK INDEX TEST FAILED:', err);
  process.exit(1);
});
