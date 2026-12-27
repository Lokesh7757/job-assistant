const assert = require('assert');
const crypto = require('crypto');
require('../helpers/testStore').isolateTestStore();
const { execFileSync } = require('child_process');
require('dotenv').config();
const { requireIsolatedMongoTest } = require('../helpers/mongo-test-safety');
requireIsolatedMongoTest((process.env.JOBFLOW_MONGODB_TEST_URI || '').trim(), 'jobflow_integration_test');
process.env.DB_AUTO_MIGRATE = 'true';

if (process.env.JOBFLOW_MONGODB_TEST_URI) {
  process.env.MONGODB_URI = process.env.JOBFLOW_MONGODB_TEST_URI;
}

const mongoose = require('mongoose');
const { initDatabase, resetDatabaseStateForTests, db } = require('../../db');

async function run() {
  const uri = (process.env.JOBFLOW_MONGODB_TEST_URI || '').trim();
  if (!uri) {
    throw new Error('MONGODB_TEST_URI_MISSING: Set JOBFLOW_MONGODB_TEST_URI to an isolated test database ending in _test. Skipped integration runs are not permitted.');
  }

  const dbName = new URL(uri).pathname.slice(1).split('?')[0];
  if (!/_test$/i.test(dbName)) {
    throw new Error(`Refusing MongoDB test URI: database name "${dbName}" must end in _test.`);
  }

  console.log(`🧪 Running MongoDB integration tests against isolated database: ${dbName}`);

  // 1. Seed legacy-format documents and conflicting legacy indexes in the isolated _test DB
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000, autoIndex: false });
  const suffix = crypto.randomBytes(6).toString('hex');

  // Drop migrations collection so legacy migration tests run cleanly
  await mongoose.connection.db.collection('migrations').deleteMany({}).catch(() => {});

  // Seed legacy EmailAttempt with unique attemptId_1 / idempotencyKey_1 and missing recordId
  const legacyAttemptId = `legacy-attempt-${suffix}`;
  await db.EmailAttempt.collection.dropIndexes().catch(() => {});
  await db.EmailAttempt.collection.createIndex({ attemptId: 1 }, { unique: true });
  await db.EmailAttempt.collection.createIndex({ idempotencyKey: 1 }, { unique: true });
  await db.EmailAttempt.collection.insertOne({
    attemptId: legacyAttemptId,
    jobId: `legacy-job-${suffix}`,
    idempotencyKey: `legacy-key-${legacyAttemptId}`,
    recipient: 'hr@example.invalid',
    status: 'confirmed_failure',
    startedAt: new Date()
  });

  // Seed legacy Job with conflicting non-unique/non-sparse fingerprint_1 index, empty fingerprint,
  // an unrelated job, AND a genuine duplicate fingerprint pair to verify safe duplicate resolution
  const legacyJobId = `legacy-job-${suffix}`;
  const unrelatedJobId = `unrelated-job-${suffix}`;
  const unrelatedFp = `unrelated backend engineer|othercorp|https://example.invalid/jobs/${suffix}`;
  const dupFp = `full stack developer (mern stack)|company: ever grow digital solutions pvt. ltd.|${suffix}`;
  const dupCanonicalId = `dup-canonical-${suffix}`;
  const dupArchiveId = `dup-archive-${suffix}`;
  await db.Job.collection.dropIndexes().catch(() => {});
  await db.Job.collection.createIndex({ fingerprint: 1 }, { unique: false, sparse: false });
  await db.Job.collection.insertMany([
    {
      jobId: legacyJobId,
      source: 'manual',
      parsed: { title: 'Legacy Backend Engineer', company: 'LegacyCorp' },
      status: 'Saved',
      fingerprint: ''
    },
    {
      jobId: unrelatedJobId,
      source: 'manual',
      parsed: { title: 'Unrelated Backend Engineer', company: 'OtherCorp' },
      status: 'Saved',
      fingerprint: unrelatedFp
    },
    {
      jobId: dupArchiveId,
      source: 'manual',
      parsed: { title: 'Full Stack Developer (MERN Stack)', company: 'Company: Ever Grow Digital Solutions Pvt. Ltd.', raw: 'MERN Stack job at Ever Grow' },
      status: 'Needs review',
      fingerprint: dupFp,
      createdAt: new Date(Date.now() - 2000)
    },
    {
      jobId: dupCanonicalId,
      source: 'manual',
      parsed: { title: 'Full Stack Developer (MERN Stack)', company: 'Company: Ever Grow Digital Solutions Pvt. Ltd.', raw: 'MERN Stack job at Ever Grow' },
      status: 'Email sent',
      sentAt: new Date(),
      messageId: '<test-msg@gmail.com>',
      fingerprint: dupFp,
      createdAt: new Date(Date.now() - 1000)
    }
  ]);
  await db.Application.collection.insertOne({
    appId: `dup-app-${suffix}`,
    jobId: dupCanonicalId,
    status: 'Email sent',
    sentAt: new Date()
  });
  await db.EmailAttempt.collection.insertOne({
    recordId: crypto.randomUUID(),
    attemptId: `dup-attempt-${suffix}`,
    jobId: dupCanonicalId,
    idempotencyKey: `dup-key-${suffix}`,
    recipient: 'hr@evergrowdigitalsolutions.com',
    status: 'accepted_by_provider',
    providerMessageId: '<test-msg@gmail.com>',
    startedAt: new Date()
  });

  // Simulate an interrupted v2 migration record in migrations collection
  await mongoose.connection.db.collection('migrations').insertOne({
    version: 'v2_job_fingerprint_unique_sparse',
    name: 'Interrupted v2',
    status: 'failed',
    appliedAt: new Date(),
    details: { error: 'Simulated interruption' }
  });
  await mongoose.disconnect();

  // 2. Test MongoDB initialization failure handling (must fail clearly, never fall back to local storage)
  resetDatabaseStateForTests();
  const savedUri = process.env.MONGODB_URI;
  process.env.MONGODB_URI = 'mongodb://127.0.0.1:27099/unreachable_test?serverSelectionTimeoutMS=500';
  await assert.rejects(
    () => initDatabase({ forceReinit: true }),
    /connect|ECONNREFUSED|EACCES|timed out|Server selection/i,
    'Unreachable MongoDB must fail clearly without falling back to local storage'
  );
  assert.strictEqual(db.isConnected(), false);
  assert.strictEqual(db.isInitialized(), false);

  // 3. Test single-flight initialization & duplicate initialization prevention
  process.env.MONGODB_URI = savedUri;
  resetDatabaseStateForTests();
  const [init1, init2] = await Promise.all([initDatabase(), initDatabase()]);
  assert.strictEqual(init1.mode, 'mongodb');
  assert.strictEqual(init2.mode, 'mongodb');
  assert.strictEqual(db.isConnected(), true);
  assert.strictEqual(db.isInitialized(), true);

  // 4. Verify legacy index migration & existing record preservation
  const migratedLegacy = await db.EmailAttempt.findOne({ attemptId: legacyAttemptId }).lean();
  assert.ok(migratedLegacy?.recordId, 'Index migration must backfill recordId without deleting legacy attempt');
  const attemptIndexes = await db.EmailAttempt.collection.indexes();
  assert.ok(!attemptIndexes.some(index => index.name === 'attemptId_1' && index.unique), 'Legacy unique attemptId index must be removed');
  assert.ok(attemptIndexes.some(index => index.key?.recordId === 1 && index.unique), 'Unique recordId index must exist');

  const preservedLegacyJob = await db.Job.findOne({ jobId: legacyJobId }).lean();
  assert.ok(preservedLegacyJob, 'Legacy job record must be preserved after fingerprint migration');
  assert.strictEqual(preservedLegacyJob.fingerprint, undefined, 'Empty legacy fingerprint should be unset cleanly');

  const canonicalJob = await db.Job.findOne({ jobId: dupCanonicalId }).lean();
  assert.strictEqual(canonicalJob.status, 'Email sent');
  assert.strictEqual(canonicalJob.fingerprint, dupFp, 'Canonical job must retain its fingerprint');
  const archivedJob = await db.Job.findOne({ jobId: dupArchiveId }).lean();
  assert.strictEqual(archivedJob.isArchivedDuplicate, true);
  assert.strictEqual(archivedJob.duplicateOf, dupCanonicalId);
  assert.strictEqual(archivedJob.fingerprint, undefined, 'Archived duplicate must have fingerprint unset');
  const preservedApp = await db.Application.findOne({ jobId: dupCanonicalId }).lean();
  assert.ok(preservedApp, 'Canonical Application record must be preserved');
  const preservedAttempt = await db.EmailAttempt.findOne({ jobId: dupCanonicalId }).lean();
  assert.ok(preservedAttempt, 'Canonical EmailAttempt record must be preserved');
  const dupAuditLog = await db.ActivityLog.findOne({ entityId: dupCanonicalId, action: 'duplicate_archived' }).lean();
  assert.ok(dupAuditLog, 'ActivityLog audit entry must be created for duplicate archival');
  const unrelatedJob = await db.Job.findOne({ jobId: unrelatedJobId }).lean();
  assert.strictEqual(unrelatedJob.fingerprint, unrelatedFp, 'Unrelated job must remain completely unchanged');
  assert.strictEqual(unrelatedJob.status, 'Saved');

  const jobIndexes = await db.Job.collection.indexes();
  const fpIdx = jobIndexes.find(i => i.key?.fingerprint === 1);
  assert.ok(fpIdx && fpIdx.unique && fpIdx.sparse, 'Job fingerprint_1 index must be unique and sparse after migration');

  // Verify migration execution order and idempotency
  const m1_5 = await db.Migration.findOne({ version: 'v1_5_resolve_duplicate_job_fingerprints' }).lean();
  const m2 = await db.Migration.findOne({ version: 'v2_job_fingerprint_unique_sparse' }).lean();
  assert.strictEqual(m1_5.status, 'completed');
  assert.strictEqual(m2.status, 'completed');
  assert.ok(new Date(m1_5.appliedAt) <= new Date(m2.appliedAt), 'Duplicate resolution must execute before v2 index migration');
  await initDatabase({ forceReinit: true }); // Idempotent rerun

  // Verify rollback + re-application via initDatabase
  const { rollbackDuplicateResolution } = require('../../migrations/resolve-duplicate-fingerprints');
  const rb = await rollbackDuplicateResolution(mongoose.connection.db, [dupArchiveId]);
  assert.strictEqual(rb.restored, 1, 'Rollback must restore archived duplicate');
  await db.Migration.deleteMany({ version: { $in: ['v1_5_resolve_duplicate_job_fingerprints', 'v2_job_fingerprint_unique_sparse'] } });
  await initDatabase({ forceReinit: true });
  const reArchived = await db.Job.findOne({ jobId: dupArchiveId }).lean();
  assert.strictEqual(reArchived.isArchivedDuplicate, true, 'Re-running initDatabase must re-archive duplicate cleanly');

  // 5. Require server.js after test env is active (with test mode & scheduler disabled)
  process.env.NODE_ENV = 'test';
  process.env.SCHEDULER_ENABLED = 'false';
  const app = require('../../server');

  // 6. Test normalized URL fingerprinting & concurrent duplicate job ingestion
  const linkedinJobId = `99887766${suffix.slice(0, 4)}`;
  const canonicalLinkedInUrl = `https://linkedin.com/jobs/view/node-developer-at-acme-${linkedinJobId}`;
  const url1 = `https://www.linkedin.com/jobs/view/node-developer-at-acme-${linkedinJobId}/?trackingId=abc&utm_source=share#apply`;
  const url2 = `http://in.linkedin.com/jobs/view/node-developer-at-acme-${linkedinJobId}/?trk=feed&refId=ref-123&lipi=urn%3Ali%3Apage%3Ad_jobs&trackingId=xyz#details`;
  assert.strictEqual(app.normalizeJobUrl(url1), app.normalizeJobUrl(url2), 'Equivalent LinkedIn URLs with tracking params must normalize identically');
  assert.strictEqual(app.normalizeJobUrl(url1), canonicalLinkedInUrl, 'Canonicalization must retain the meaningful LinkedIn job path and ID');
  assert.strictEqual(
    app.normalizeJobUrl(`${canonicalLinkedInUrl}/?position=1&trackingId=abc#apply`),
    `${canonicalLinkedInUrl}?position=1`,
    'Normalization must remove tracking and fragments while retaining meaningful query data'
  );

  const idOnlyUrl = `https://linkedin.com/jobs/view/${linkedinJobId}?trk=feed`;
  const differentJobId = `${linkedinJobId}f`;
  const differentJobUrl = `https://linkedin.com/jobs/view/node-developer-at-acme-${differentJobId}?lipi=tracking`;
  const fingerprintInput = { title: 'Node.js Backend Developer', company: `Acme-${suffix}` };
  assert.strictEqual(
    app.buildJobFingerprint(fingerprintInput, url1),
    app.buildJobFingerprint(fingerprintInput, idOnlyUrl),
    'Slugged and ID-only LinkedIn URLs for the same job ID must share a duplicate fingerprint'
  );
  assert.notStrictEqual(
    app.buildJobFingerprint(fingerprintInput, url1),
    app.buildJobFingerprint(fingerprintInput, differentJobUrl),
    'Different LinkedIn job IDs must retain distinct duplicate fingerprints'
  );

  const rawPost = `Hiring Node.js Backend Developer at Acme-${suffix}\nRequired skills: Node.js, Express, MongoDB, REST APIs.\nExperience: 2-4 years\nLocation: Pune`;
  const [ingest1, ingest2] = await Promise.all([
    app.analyzeAndSave(rawPost, 'manual', url1),
    app.analyzeAndSave(rawPost, 'manual', url2)
  ]);
  const dupCount = [ingest1, ingest2].filter(r => r.duplicate).length;
  const freshCount = [ingest1, ingest2].filter(r => !r.duplicate).length;
  assert.strictEqual(freshCount, 1, 'Concurrent duplicate ingestion must insert exactly 1 job');
  assert.strictEqual(dupCount, 1, 'Concurrent duplicate ingestion must flag the second as duplicate');
  const insertedLinkedInJob = ingest1.duplicate ? ingest2 : ingest1;
  assert.strictEqual(insertedLinkedInJob.sourceUrl, canonicalLinkedInUrl, 'Insertion must store the normalized canonical LinkedIn URL');
  assert.strictEqual(insertedLinkedInJob.linkedinUrl, canonicalLinkedInUrl, 'Insertion must preserve the canonical LinkedIn URL in linkedinUrl');
  const idOnlyIngest = await app.analyzeAndSave(rawPost, 'manual', idOnlyUrl);
  assert.strictEqual(idOnlyIngest.duplicate, true, 'ID-only alias of an inserted LinkedIn job must be detected on insertion');
  const differentJobIngest = await app.analyzeAndSave(rawPost, 'manual', differentJobUrl);
  assert.notStrictEqual(differentJobIngest.duplicate, true, 'A different LinkedIn job ID must be inserted as a separate vacancy');

  // 7. Test competing scheduler worker claims
  const eventId = `mongo-event-${suffix}`;
  await db.createScheduledEvent({ eventId, jobId: `mongo-job-${suffix}`, scheduledAt: new Date(Date.now() - 1000), status: 'pending', payload: {} });
  const claims = await Promise.all([db.claimScheduledEvent(eventId, 'mongo-worker-a'), db.claimScheduledEvent(eventId, 'mongo-worker-b')]);
  assert.strictEqual(claims.filter(Boolean).length, 1, 'Only one MongoDB worker may claim the event');

  const owner = claims.find(Boolean).claimedBy;
  assert.ok(await db.ownsScheduledEvent(eventId, owner));
  const finished = await db.transitionScheduledEvent(eventId, owner, 'processed');
  assert.strictEqual(finished.status, 'processed');
  assert.strictEqual(await db.claimScheduledEvent(eventId, 'late-worker'), null, 'Processed event must not be claimed again');

  // 8. Test cancellation versus dispatch claim race
  const cancelId = `mongo-cancel-${suffix}`;
  const cancelJob = `mongo-job-cancel-${suffix}`;
  await db.createScheduledEvent({ eventId: cancelId, jobId: cancelJob, scheduledAt: new Date(Date.now() - 1000), status: 'pending', payload: {} });
  const [cancelled, claim] = await Promise.all([db.cancelPendingScheduledEvents(cancelJob), db.claimScheduledEvent(cancelId, 'race-worker')]);
  assert.ok(Boolean(cancelled.modifiedCount) !== Boolean(claim), 'MongoDB cancel and claim must have one winner');

  // 9. Test lease expiration and recovery (in-flight -> ambiguous)
  const leaseId = `mongo-lease-${suffix}`;
  const leaseJobId = `mongo-job-lease-${suffix}`;
  const attemptId = `mongo-attempt-${suffix}`;
  await db.saveJob({ id: leaseJobId, jobId: leaseJobId, status: 'Sending', parsed: { title: 'Integration role' } });
  await db.createScheduledEvent({ eventId: leaseId, jobId: leaseJobId, scheduledAt: new Date(Date.now() - 1000), status: 'pending', payload: {} });
  await db.claimScheduledEvent(leaseId, 'crashed-worker', -1000);
  await db.appendEmailAttemptOutcome({
    attemptId,
    jobId: leaseJobId,
    eventId: leaseId,
    idempotencyKey: `mongo-key-${suffix}`,
    recipient: 'hr@example.invalid',
    status: 'in_flight',
    startedAt: new Date(Date.now() - 1000)
  });
  await db.recoverExpiredScheduledEvents();
  assert.strictEqual((await db.findLatestAttempt(attemptId)).status, 'ambiguous');
  assert.strictEqual((await db.getJobById(leaseJobId)).status, 'Ambiguous');
  assert.strictEqual(await db.claimScheduledEvent(leaseId, 'recovery-worker'), null);

  const history = await db.getEmailAttempts(attemptId);
  assert.strictEqual(history.length, 2, 'Lease reconciliation appends outcome without changing original attempt');
  assert.strictEqual(history[0].status, 'in_flight');

  // 10. Test SMTP acceptance, rejection, timeout, bounded retries with backoff, and no real email in test mode
  app.resetSmtpTransport();
  const realEmailBlockedJob = {
    id: `real-block-${suffix}`,
    parsed: { title: 'Backend Dev', company: 'TestCo' },
    recipient: 'hr@example.invalid',
    selectedProfileId: 'nodejs',
    emailDraft: { subject: 'App', body: 'Body' }
  };
  await assert.rejects(
    () => app.sendEmailForJob(realEmailBlockedJob, { clientNonce: suffix }),
    /REAL_EMAIL_BLOCKED_IN_TEST/i,
    'Real SMTP delivery must be blocked when NODE_ENV=test and no mock transport is set'
  );

  // Scheduler-disabled mode check
  const disabledResult = await app.dispatchDueScheduledJobs();
  assert.strictEqual(disabledResult.disabled, true, 'Scheduler-disabled mode must not dispatch');
  assert.strictEqual(app.startEmailScheduler(), false, 'startEmailScheduler must return false when disabled');

  // Confirmed failure bounded retry with backoff via dispatchDueScheduledJobs({ allowWhenDisabled: true })
  const retryJobId = `mongo-retry-job-${suffix}`;
  const retryEventId = `mongo-retry-evt-${suffix}`;
  await db.saveJob({
    id: retryJobId,
    jobId: retryJobId,
    status: 'Scheduled',
    recipient: 'hr@example.invalid',
    selectedProfileId: 'nodejs',
    emailDraft: { subject: 'Application', body: 'Test body' },
    parsed: { title: 'Node.js Developer', company: 'RetryCorp' }
  });
  await db.createScheduledEvent({
    eventId: retryEventId,
    jobId: retryJobId,
    scheduledAt: new Date(Date.now() - 1000),
    status: 'pending',
    payload: { recipient: 'hr@example.invalid', profileId: 'nodejs', subject: 'Application', body: 'Test body' }
  });

  app.setSmtpTransportForTests({
    sendMail: async () => {
      const err = new Error('550 mailbox unavailable');
      err.responseCode = 550;
      throw err;
    }
  });
  await app.dispatchDueScheduledJobs({ allowWhenDisabled: true, retryBackoffMs: 5000 });
  const retriedEvent = await db.ScheduledEvent.findOne({ eventId: retryEventId }).lean();
  assert.strictEqual(retriedEvent.status, 'pending');
  assert.strictEqual(retriedEvent.retryCount, 1);
  assert.ok(new Date(retriedEvent.scheduledAt).getTime() > Date.now(), 'Confirmed failure retry must schedule with backoff in the future');

  // Ambiguous outcome must NEVER auto-retry
  const ambJobId = `mongo-amb-job-${suffix}`;
  const ambEventId = `mongo-amb-evt-${suffix}`;
  await db.saveJob({
    id: ambJobId,
    jobId: ambJobId,
    status: 'Scheduled',
    recipient: 'hr@example.invalid',
    selectedProfileId: 'nodejs',
    emailDraft: { subject: 'Application', body: 'Test body' },
    parsed: { title: 'Node.js Developer', company: 'AmbCorp' }
  });
  await db.createScheduledEvent({
    eventId: ambEventId,
    jobId: ambJobId,
    scheduledAt: new Date(Date.now() - 1000),
    status: 'pending',
    payload: { recipient: 'hr@example.invalid', profileId: 'nodejs', subject: 'Application', body: 'Test body' }
  });
  app.setSmtpTransportForTests({
    sendMail: async () => {
      const err = new Error('Connection timed out');
      err.code = 'ETIMEDOUT';
      throw err;
    }
  });
  await app.dispatchDueScheduledJobs({ allowWhenDisabled: true });
  const ambEvent = await db.ScheduledEvent.findOne({ eventId: ambEventId }).lean();
  assert.strictEqual(ambEvent.status, 'ambiguous', 'Ambiguous outcome must not enter automatic retry');
  assert.strictEqual((await db.getJobById(ambJobId)).status, 'Ambiguous');

  app.resetSmtpTransport();

  // 11. Persistence across simulated application restart
  const persistedEventId = `mongo-restart-${suffix}`;
  await db.createScheduledEvent({ eventId: persistedEventId, jobId: `mongo-restart-job-${suffix}`, scheduledAt: new Date(Date.now() - 1000), status: 'pending', payload: {} });
  await db.ScheduledEvent.updateOne({ eventId: persistedEventId }, { $set: { lastError: 'restart-check' } });
  const restartProbe = `const mongoose=require('mongoose'); mongoose.connect(process.env.JOBFLOW_MONGODB_TEST_URI).then(async()=>{const d=mongoose.connection.db;const e=await d.collection('scheduledevents').findOne({eventId:${JSON.stringify(persistedEventId)}});if(!e||e.lastError!=='restart-check')process.exitCode=2;await mongoose.disconnect()}).catch(e=>{console.error(e);process.exitCode=3})`;
  execFileSync(process.execPath, ['-e', restartProbe], {
    stdio: 'inherit',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, MONGODB_URI: uri, JOBFLOW_MONGODB_TEST_URI: uri }
  });

  // 12. Partial state recovery (expired lease without attempt + accepted_by_provider recovery)
  const partialEventId = `mongo-partial-${suffix}`;
  const partialJobId = `mongo-partial-job-${suffix}`;
  await db.saveJob({ id: partialJobId, jobId: partialJobId, status: 'Saved', parsed: { title: 'Partial update recovery' } });
  await db.createScheduledEvent({ eventId: partialEventId, jobId: partialJobId, scheduledAt: new Date(Date.now() - 1000), status: 'pending', payload: {} });
  await db.claimScheduledEvent(partialEventId, 'partial-worker', -1000);
  await db.recoverExpiredScheduledEvents();
  assert.strictEqual((await db.getJobById(partialJobId)).status, 'Scheduled', 'Recovery must repair job/event mismatch after partial update');
  assert.strictEqual((await db.ScheduledEvent.findOne({ eventId: partialEventId }).lean()).status, 'pending');

  // 13. Provider acceptance followed by a failed persistence write must never resend.
  const crashJobId = `mongo-crash-${suffix}`;
  const crashEventId = `mongo-crash-event-${suffix}`;
  const crashJob = { id: crashJobId, status: 'Sending', recipient: 'hr@example.invalid', selectedProfileId: 'nodejs',
    parsed: { title: 'Node.js Developer', company: 'Example' }, emailDraft: { subject: 'Application', body: 'Test body' } };
  await db.saveJob(crashJob);
  await db.createScheduledEvent({ eventId: crashEventId, jobId: crashJobId, scheduledAt: new Date(), status: 'pending', payload: {} });
  await db.claimScheduledEvent(crashEventId, 'crashed-worker', -1000);
  let fakeSends = 0;
  app.setSmtpTransportForTests({ sendMail: async () => { fakeSends++; return { messageId: 'fixture-accepted', response: '250 accepted' }; } });
  const finishAttempt = db.finishEmailAttempt;
  db.finishEmailAttempt = async () => { throw new Error('Simulated database interruption'); };
  try { await assert.rejects(app.sendEmailForJob(crashJob, { eventId: crashEventId })); }
  finally { db.finishEmailAttempt = finishAttempt; }
  await db.recoverExpiredScheduledEvents();
  assert.strictEqual((await db.findLatestAttemptForEvent(crashEventId)).status, 'ambiguous');
  assert.strictEqual((await db.getJobById(crashJobId)).status, 'Ambiguous');
  assert.strictEqual((await db.ScheduledEvent.findOne({ eventId: crashEventId }).lean()).status, 'ambiguous');
  assert.strictEqual(await db.claimScheduledEvent(crashEventId, 'later-worker'), null);
  await assert.rejects(app.sendEmailForJob(crashJob, { eventId: crashEventId }));
  assert.strictEqual(fakeSends, 1);
  app.resetSmtpTransport();

  // 14. Ranking refresh persists full explanations and preserves the chosen draft.
  const { refreshSavedRankings } = require('../../rankingRefresh');
  const rankJobId = `mongo-ranking-${suffix}`;
  await db.saveJob({ id: rankJobId, status: 'Saved', selectedProfileId: 'react', emailDraft: { body: 'Reviewed draft' },
    parsed: { title: 'Node.js Developer', raw: 'Requirements: Node.js and MongoDB', company: 'Example' } });
  await db.saveCandidateProfile({ profileId: 'nodejs', verifiedAt: new Date(), skills: ['Node.js', 'MongoDB'] });
  await Promise.all([refreshSavedRankings(db), refreshSavedRankings(db)]);
  const ranked = await db.getJobById(rankJobId);
  assert.strictEqual(ranked.recommendedProfileId, ranked.ranking[0].id);
  assert.ok(ranked.ranking.find(p => p.id === 'nodejs').breakdown.requiredSkills.matched.includes('MongoDB'));
  assert.strictEqual(ranked.selectedProfileId, 'react');
  assert.strictEqual(ranked.emailDraft.body, 'Reviewed draft');
  assert.strictEqual(await db.updateJobRankingIfCurrent({ ...ranked, rankingInputKey: 'stale' }, ranked.ranking, 'stale'), false);

  console.log('✅ All MongoDB reliability integration tests passed.');
}

run()
  .catch(error => {
    console.error('❌ MongoDB integration test failed:', error.message || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState) await mongoose.disconnect();
  });
