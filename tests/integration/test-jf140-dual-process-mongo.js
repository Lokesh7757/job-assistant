/**
 * JF-140 / JF-140B — Final Isolated MongoDB Integration & Dual-Process Concurrency Suite
 *
 * Safety rules:
 *   - STRICTLY requires JOBFLOW_MONGODB_TEST_URI. NEVER falls back to MONGODB_URI.
 *   - Rejects any database whose name does not contain "test" (case-insensitive).
 *   - NEVER prints credentials or connection strings.
 *   - Uses mocked SMTP only (no real emails sent).
 *   - Cleans up ONLY documents created by this run (prefix: jf140-).
 *   - NEVER drops collections or databases.
 */
const assert = require('assert');
const { spawn } = require('child_process');
const mongoose = require('mongoose');
const { requireIsolatedMongoTest } = require('../helpers/mongo-test-safety');
const { inspectAndEnsureConcurrencyIndexes } = require('../../migrations/add-concurrency-indexes');

const RUN_PREFIX = `jf140-${Date.now()}`;
const WORKER_KEY = 'jf140-worker-key-123456';
const CRON_KEY = 'jf140-cron-key-123456';

function getValidatedTestDbName(uri) {
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('JOBFLOW_MONGODB_TEST_URI is not a valid MongoDB URI.');
  }
  const dbName = parsed.pathname.replace(/^\//, '').split('?')[0].trim();
  if (!dbName || !/test/i.test(dbName)) {
    throw new Error(`Refusing to run against non-test database "${dbName || '(none)'}". Database name must include "test".`);
  }
  return dbName;
}

function getValidatedTestUriOrFail() {
  const uri = (process.env.JOBFLOW_MONGODB_TEST_URI || '').trim();
  requireIsolatedMongoTest(uri, 'jobflow_jf140_test');
  if (!uri) {
    console.error('FAIL-CLOSED: JOBFLOW_MONGODB_TEST_URI is missing. Refusing to fall back to MONGODB_URI.');
    process.exit(1);
  }
  const dbName = getValidatedTestDbName(uri);
  return { uri, dbName };
}

// Worker subprocess mode: spawns an independent Express/Mongoose instance against JOBFLOW_MONGODB_TEST_URI
if (process.argv[2] === '--worker') {
  (async () => {
    const { uri } = getValidatedTestUriOrFail();
    process.env.NODE_ENV = 'test';
    process.env.SCHEDULER_ENABLED = 'false';
    // Explicitly bind ONLY the validated isolated test URI (never inherit a prod MONGODB_URI)
    process.env.MONGODB_URI = uri;
    process.env.APP_API_KEY = process.env.JF140_WORKER_KEY || WORKER_KEY;
    process.env.CRON_SECRET = process.env.JF140_CRON_KEY || CRON_KEY;

    const app = require('../../server');
    const { initDatabase } = require('../../db');
    await initDatabase({ forceReinit: true });

    let smtpCalls = 0;
    app.setSmtpTransportForTests({
      sendMail: async () => {
        await new Promise(r => setTimeout(r, 80));
        smtpCalls++;
        return { messageId: `${RUN_PREFIX}-mock-${process.pid}-${smtpCalls}`, response: '250 2.0.0 OK' };
      }
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const port = server.address().port;
    console.log(JSON.stringify({ event: 'worker_ready', port, pid: process.pid }));

    process.on('SIGTERM', async () => {
      server.close();
      await mongoose.disconnect().catch(() => {});
      process.exit(0);
    });
  })().catch(err => {
    console.error(JSON.stringify({ event: 'worker_error', error: err.message }));
    process.exit(1);
  });
} else {
  // Coordinator mode
  const { uri: testUri, dbName } = getValidatedTestUriOrFail();
  console.log(`Target isolated test database: ${dbName}`);

  // Explicitly bind ONLY the validated isolated test URI for db.js helper calls
  process.env.NODE_ENV = 'test';
  process.env.SCHEDULER_ENABLED = 'false';
  process.env.MONGODB_URI = testUri;

  const { db, initDatabase } = require('../../db');

  const startWorker = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [__filename, '--worker'], {
      env: {
        ...process.env,
        JOBFLOW_MONGODB_TEST_URI: testUri,
        MONGODB_URI: testUri,
        JF140_WORKER_KEY: WORKER_KEY,
        JF140_CRON_KEY: CRON_KEY
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('Worker startup timed out'));
    }, 20000);
    child.stdout.on('data', chunk => {
      buffer += chunk.toString();
      for (const line of buffer.split('\n')) {
        try {
          const msg = JSON.parse(line.trim());
          if (msg.event === 'worker_ready') {
            clearTimeout(timer);
            resolve({ child, port: msg.port, pid: msg.pid });
          }
        } catch {}
      }
    });
    child.stderr.on('data', () => {});
    child.on('exit', code => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`Worker exited with code ${code}`));
    });
  });

  const apiCall = async (port, method, urlPath, body = null, bearerToken = WORKER_KEY) => {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        ...(body !== null ? { 'Content-Type': 'application/json' } : {})
      },
      body: body === null ? undefined : JSON.stringify(body)
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };

  (async () => {
    await initDatabase({ forceReinit: true });
    const nativeDb = mongoose.connection.db;
    const workers = [];
    const createdJobIds = [];
    const createdEventIds = [];
    const createdAttemptIds = [];

    try {
      // 1. Dry-run migration first
      const dryReport = await inspectAndEnsureConcurrencyIndexes(nativeDb, { dryRun: true });
      console.log('Dry-run report:', JSON.stringify(dryReport, null, 2));
      const hasConflicts =
        dryReport.conflicts.applications.length > 0 ||
        dryReport.conflicts.emailAttempts.length > 0 ||
        dryReport.conflicts.scheduledEvents.length > 0;
      if (hasConflicts) {
        throw new Error('Duplicate conflicts detected during dry-run. Refusing to create indexes.');
      }

      // 2. Create partial unique indexes
      const applyReport = await inspectAndEnsureConcurrencyIndexes(nativeDb, { dryRun: false });
      console.log('Apply report:', JSON.stringify(applyReport, null, 2));

      // 3. Verify listIndexes() definitions & TTL safety
      const indexSummary = {};
      for (const colName of ['jobs', 'applications', 'emailattempts', 'scheduledevents', 'authsessions']) {
        const list = await nativeDb.collection(colName).listIndexes().toArray();
        indexSummary[colName] = list.map(idx => ({
          name: idx.name,
          key: idx.key,
          unique: Boolean(idx.unique),
          partialFilterExpression: idx.partialFilterExpression || null,
          expireAfterSeconds: idx.expireAfterSeconds !== undefined ? idx.expireAfterSeconds : null
        }));
      }
      console.log('Actual listIndexes():', JSON.stringify(indexSummary, null, 2));

      const jobTtls = indexSummary.jobs.filter(i => i.expireAfterSeconds !== null);
      assert.strictEqual(jobTtls.length, 0, 'Job collection MUST NOT have any TTL index');
      const authTtls = indexSummary.authsessions.filter(i => i.expireAfterSeconds !== null);
      assert.ok(authTtls.length <= 1, 'Only AuthSession expiresAt may use TTL');

      assert.ok(indexSummary.applications.some(i => i.name === 'uniq_application_job_sent' && i.unique));
      assert.ok(indexSummary.emailattempts.some(i => i.name === 'uniq_attempt_inflight_key' && i.unique));
      assert.ok(indexSummary.scheduledevents.some(i => i.name === 'uniq_active_scheduled_event_per_job' && i.unique));
      console.log('PASS: Index & TTL verification');

      // 4. Start two independent Node.js worker processes
      workers.push(await startWorker(), await startWorker());
      console.log(`Started two independent worker processes: pid=${workers[0].pid} (:${workers[0].port}), pid=${workers[1].pid} (:${workers[1].port})`);

      const seedJob = async (suffix, status = 'Saved', extra = {}) => {
        const jobId = `${RUN_PREFIX}-${suffix}`;
        createdJobIds.push(jobId);
        await nativeDb.collection('jobs').insertOne({
          jobId,
          status,
          source: 'manual',
          recipient: 'hr@example.invalid',
          selectedProfileId: 'fullstack',
          selectedResumeFile: 'Lokesh_Khankari.pdf',
          parsed: { title: `Role ${suffix}`, company: `Co ${suffix}`, location: 'Pune', email: 'hr@example.invalid' },
          emailDraft: { subject: `Application ${suffix}`, body: 'Hello team.' },
          createdAt: new Date(),
          updatedAt: new Date(),
          ...extra
        });
        return jobId;
      };

      const seedEvent = async (suffix, jobId, fields = {}) => {
        const eventId = `${RUN_PREFIX}-evt-${suffix}`;
        createdEventIds.push(eventId);
        await nativeDb.collection('scheduledevents').insertOne({
          eventId,
          jobId,
          scheduledAt: new Date(Date.now() - 5000),
          status: 'pending',
          retryCount: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...fields
        });
        return eventId;
      };

      const seedAttempt = async (suffix, jobId, fields = {}) => {
        const recordId = `${RUN_PREFIX}-rec-${suffix}`;
        const attemptId = fields.attemptId || `${RUN_PREFIX}-att-${suffix}`;
        if (!createdAttemptIds.includes(attemptId)) createdAttemptIds.push(attemptId);
        await nativeDb.collection('emailattempts').insertOne({
          recordId,
          attemptId,
          jobId,
          idempotencyKey: fields.idempotencyKey || `${RUN_PREFIX}-ikey-${suffix}`,
          recipient: 'hr@example.invalid',
          status: 'in_flight',
          startedAt: new Date(),
          createdAt: new Date(),
          ...fields
        });
        return { recordId, attemptId };
      };

      const futureIso = new Date(Date.now() + 3600000).toISOString();

      // ── Scenario A: Two simultaneous Send Now across 2 processes ────────────
      const jSend = await seedJob('double-send');
      const [s1, s2] = await Promise.all([
        apiCall(workers[0].port, 'POST', `/api/jobs/${jSend}/send`, {}),
        apiCall(workers[1].port, 'POST', `/api/jobs/${jSend}/send`, {})
      ]);
      assert.deepStrictEqual([s1.status, s2.status].sort(), [200, 409]);
      const sendApps = await nativeDb.collection('applications').countDocuments({ jobId: jSend, status: 'Email sent' });
      assert.strictEqual(sendApps, 1, 'Exactly one Email sent Application row must exist');
      console.log('PASS: Dual-process double Send Now');

      // ── Scenario B: Two simultaneous Schedule across 2 processes ────────────
      const jSched = await seedJob('double-sched');
      const [sc1, sc2] = await Promise.all([
        apiCall(workers[0].port, 'POST', `/api/jobs/${jSched}/schedule`, { scheduledAt: futureIso }),
        apiCall(workers[1].port, 'POST', `/api/jobs/${jSched}/schedule`, { scheduledAt: futureIso })
      ]);
      assert.deepStrictEqual([sc1.status, sc2.status].sort(), [200, 409]);
      const activeEvents = await nativeDb.collection('scheduledevents').countDocuments({
        jobId: jSched, status: { $in: ['pending', 'claimed'] }
      });
      assert.strictEqual(activeEvents, 1, 'Exactly one active ScheduledEvent must exist');
      console.log('PASS: Dual-process double Schedule');

      // ── Scenario C: Simultaneous Send Now vs Schedule across 2 processes ────
      const jSvs = await seedJob('send-vs-sched');
      const [sv1, sv2] = await Promise.all([
        apiCall(workers[0].port, 'POST', `/api/jobs/${jSvs}/send`, {}),
        apiCall(workers[1].port, 'POST', `/api/jobs/${jSvs}/schedule`, { scheduledAt: futureIso })
      ]);
      assert.deepStrictEqual([sv1.status, sv2.status].sort(), [200, 409]);
      console.log('PASS: Dual-process Send Now vs Schedule');

      // ── Scenario D: Duplicate in_flight EmailAttempt rejected by unique index
      const dupKey = `${RUN_PREFIX}-inflight-key`;
      const attResults = await Promise.allSettled([
        seedAttempt('dup-1', jSend, { idempotencyKey: dupKey, status: 'in_flight' }),
        seedAttempt('dup-2', jSend, { idempotencyKey: dupKey, status: 'in_flight' })
      ]);
      const fulfilled = attResults.filter(r => r.status === 'fulfilled').length;
      const rejected11000 = attResults.filter(r => r.status === 'rejected' && r.reason?.code === 11000).length;
      assert.strictEqual(fulfilled, 1);
      assert.strictEqual(rejected11000, 1);
      console.log('PASS: MongoDB partial unique index rejected duplicate in_flight EmailAttempt (E11000)');

      // ── Scenario E (JF-140B #1): Cron claim vs Cancel across 2 processes ────
      const jCronCancel = await seedJob('cron-vs-cancel', 'Scheduled', {
        scheduledAt: new Date(Date.now() - 10000)
      });
      const evtCronCancel = await seedEvent('cron-vs-cancel', jCronCancel, {
        status: 'pending',
        scheduledAt: new Date(Date.now() - 10000)
      });
      const [cronRes, cancelRes] = await Promise.all([
        apiCall(workers[0].port, 'POST', '/api/cron/dispatch-due', {}, CRON_KEY),
        apiCall(workers[1].port, 'POST', `/api/jobs/${jCronCancel}/cancel-schedule`, {})
      ]);
      assert.strictEqual(cronRes.status, 200, `Cron dispatch expected 200, got ${cronRes.status}`);
      assert.ok([200, 409].includes(cancelRes.status), `Cancel expected 200 or 409, got ${cancelRes.status}`);

      const ccEvent = await nativeDb.collection('scheduledevents').findOne({ eventId: evtCronCancel });
      const ccJob = await nativeDb.collection('jobs').findOne({ jobId: jCronCancel });
      const ccAccepted = await nativeDb.collection('emailattempts').countDocuments({
        jobId: jCronCancel, status: 'accepted_by_provider'
      });
      const ccApps = await nativeDb.collection('applications').countDocuments({
        jobId: jCronCancel, status: 'Email sent'
      });

      assert.ok(ccEvent, 'ScheduledEvent must still exist (never deleted)');
      assert.ok(ccJob, 'Job must still exist (never deleted)');
      if (cancelRes.status === 200) {
        // Cancel won before cron could claim
        assert.strictEqual(ccEvent.status, 'cancelled');
        assert.strictEqual(ccJob.status, 'Saved');
        assert.strictEqual(ccJob.scheduledAt, null);
        assert.strictEqual(ccAccepted, 0, 'Cancelled event must never be sent');
        assert.strictEqual(ccApps, 0, 'Cancelled event must never create Email sent Application');
      } else {
        // Cron claimed first and won
        assert.ok(['processed', 'claimed'].includes(ccEvent.status), `Unexpected event status ${ccEvent.status}`);
        assert.ok(ccAccepted <= 1, 'At most one accepted_by_provider attempt allowed');
        assert.ok(ccApps <= 1, 'At most one Email sent Application allowed');
        if (ccEvent.status === 'processed') {
          assert.strictEqual(ccJob.status, 'Email sent');
          assert.strictEqual(ccAccepted, 1);
          assert.strictEqual(ccApps, 1);
        }
      }
      console.log(`PASS: Dual-process Cron claim vs Cancel (winner: ${cancelRes.status === 200 ? 'cancel' : 'cron'})`);

      // ── Scenario F (JF-140B #2): Schedule vs Cancel across 2 processes ──────
      const jSchedCancel = await seedJob('sched-vs-cancel', 'Scheduled', {
        scheduledAt: new Date(Date.now() + 7200000)
      });
      await seedEvent('sched-vs-cancel', jSchedCancel, {
        status: 'pending',
        scheduledAt: new Date(Date.now() + 7200000)
      });
      const [scRaceRes, cancelRaceRes] = await Promise.all([
        apiCall(workers[0].port, 'POST', `/api/jobs/${jSchedCancel}/schedule`, {
          scheduledAt: new Date(Date.now() + 10800000).toISOString()
        }),
        apiCall(workers[1].port, 'POST', `/api/jobs/${jSchedCancel}/cancel-schedule`, {})
      ]);
      assert.ok([200, 409].includes(scRaceRes.status), `Schedule expected 200 or 409, got ${scRaceRes.status}`);
      assert.ok([200, 409].includes(cancelRaceRes.status), `Cancel expected 200 or 409, got ${cancelRaceRes.status}`);

      const scActiveCount = await nativeDb.collection('scheduledevents').countDocuments({
        jobId: jSchedCancel, status: { $in: ['pending', 'claimed'] }
      });
      const scFinalJob = await nativeDb.collection('jobs').findOne({ jobId: jSchedCancel });
      assert.ok(scActiveCount <= 1, 'At most one active ScheduledEvent may exist');
      if (scActiveCount === 0) {
        assert.notStrictEqual(scFinalJob.status, 'Scheduled', 'Job with 0 active events must not remain Scheduled');
        assert.strictEqual(scFinalJob.scheduledAt, null);
      } else {
        assert.strictEqual(scFinalJob.status, 'Scheduled', 'Job with 1 active event must remain Scheduled');
        assert.ok(scFinalJob.scheduledAt, 'Scheduled job must have scheduledAt set');
      }

      // Explicitly verify a CLAIMED event cannot be cancelled incorrectly
      const jClaimedCancel = await seedJob('claimed-no-cancel', 'Scheduled', {
        scheduledAt: new Date(Date.now() - 2000)
      });
      const evtClaimed = await seedEvent('claimed-no-cancel', jClaimedCancel, {
        status: 'claimed',
        claimedBy: `${RUN_PREFIX}-active-worker`,
        claimedAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + 120000)
      });
      const claimedCancelRes = await apiCall(workers[0].port, 'POST', `/api/jobs/${jClaimedCancel}/cancel-schedule`, {});
      assert.strictEqual(claimedCancelRes.status, 409, 'Cancelling a claimed event MUST return 409');
      const evtClaimedAfter = await nativeDb.collection('scheduledevents').findOne({ eventId: evtClaimed });
      assert.strictEqual(evtClaimedAfter.status, 'claimed');
      assert.strictEqual(evtClaimedAfter.claimedBy, `${RUN_PREFIX}-active-worker`);
      const jClaimedAfter = await nativeDb.collection('jobs').findOne({ jobId: jClaimedCancel });
      assert.strictEqual(jClaimedAfter.status, 'Scheduled');
      console.log('PASS: Dual-process Schedule vs Cancel & claimed event cancel guard');

      // ── Scenario G (JF-140B #3): Expired scheduling reservation recovery ────
      // 3a. No active event -> restores previous status
      const jExpOrphan = await seedJob('exp-res-orphan', 'Needs review');
      const histCancelledEvt = await seedEvent('hist-cancelled', jExpOrphan, {
        status: 'cancelled',
        scheduledAt: new Date(Date.now() - 86400000)
      });
      const claimedOrphan = await db.claimJobForSchedule(jExpOrphan, { schedulePreviousStatus: 'Needs review' }, -1000);
      assert.ok(claimedOrphan && claimedOrphan.status === 'Scheduled');

      // 3b. Active pending event -> preserves Scheduled and clears expiry
      const jExpPending = await seedJob('exp-res-pending', 'Saved');
      await db.claimJobForSchedule(jExpPending, { schedulePreviousStatus: 'Saved' }, -1000);
      await seedEvent('exp-res-pending', jExpPending, {
        status: 'pending',
        scheduledAt: new Date(Date.now() + 3600000)
      });

      // 3c. Active claimed event (unexpired lease) -> preserves Scheduled and clears expiry
      const jExpClaimed = await seedJob('exp-res-claimed', 'Saved');
      await db.claimJobForSchedule(jExpClaimed, { schedulePreviousStatus: 'Saved' }, -1000);
      await seedEvent('exp-res-claimed', jExpClaimed, {
        status: 'claimed',
        scheduledAt: new Date(Date.now() - 5000),
        claimedBy: `${RUN_PREFIX}-lease-holder`,
        leaseExpiresAt: new Date(Date.now() + 120000)
      });

      const recoveredReservations = await db.recoverExpiredScheduledEvents();
      assert.ok(recoveredReservations >= 1, 'Expected at least 1 recovered expired reservation');

      const orphanAfter = await nativeDb.collection('jobs').findOne({ jobId: jExpOrphan });
      assert.ok(orphanAfter, 'Recovery MUST NOT delete the Job document');
      assert.strictEqual(orphanAfter.status, 'Needs review');
      assert.strictEqual(orphanAfter.scheduledAt, null);
      assert.strictEqual(orphanAfter.scheduleReservationExpiresAt, null);
      assert.strictEqual(orphanAfter.schedulePreviousStatus, '');

      const pendingAfter = await nativeDb.collection('jobs').findOne({ jobId: jExpPending });
      assert.ok(pendingAfter && pendingAfter.status === 'Scheduled');
      assert.strictEqual(pendingAfter.scheduleReservationExpiresAt, null);

      const claimedAfter = await nativeDb.collection('jobs').findOne({ jobId: jExpClaimed });
      assert.ok(claimedAfter && claimedAfter.status === 'Scheduled');
      assert.strictEqual(claimedAfter.scheduleReservationExpiresAt, null);
      console.log('PASS: Expired scheduling reservation recovery (orphan, pending, claimed)');

      // ── Scenario H (JF-140B #4): Historical retention, append-only & no auto-resend
      // Verify cancelled event still present
      const histCancelledAfter = await nativeDb.collection('scheduledevents').findOne({ eventId: histCancelledEvt });
      assert.ok(histCancelledAfter && histCancelledAfter.status === 'cancelled', 'Cancelled event must remain');

      // Verify append-only EmailAttempt history on stale in_flight reconciliation
      const jAppend = await seedJob('append-only', 'Sending', {
        updatedAt: new Date(Date.now() - 10 * 60 * 1000)
      });
      const staleAttemptId = `${RUN_PREFIX}-att-stale`;
      await seedAttempt('stale-inflight', jAppend, {
        attemptId: staleAttemptId,
        idempotencyKey: `${RUN_PREFIX}-ikey-stale`,
        status: 'in_flight',
        startedAt: new Date(Date.now() - 10 * 60 * 1000)
      });
      const reconcileRes = await db.reconcileStuckJobs(5 * 60 * 1000);
      assert.ok(reconcileRes.reconciledJobs >= 1 && reconcileRes.reconciledAttempts >= 1);
      const attemptRows = await nativeDb.collection('emailattempts')
        .find({ attemptId: staleAttemptId })
        .sort({ createdAt: 1 })
        .toArray();
      assert.strictEqual(attemptRows.length, 2, 'EmailAttempt history must be append-only (2 rows)');
      assert.strictEqual(attemptRows[0].status, 'in_flight', 'Original in_flight record must be untouched');
      assert.strictEqual(attemptRows[1].status, 'ambiguous', 'Appended record must be ambiguous');
      assert.strictEqual(attemptRows[1].failureClass, 'stale_in_flight_timeout');

      // Verify accepted and ambiguous SMTP outcomes are never automatically resent
      const jAccepted = await seedJob('no-resend-accepted', 'Sending');
      const evtAccepted = await seedEvent('no-resend-accepted', jAccepted, {
        status: 'claimed',
        claimedBy: `${RUN_PREFIX}-dead-worker-1`,
        leaseExpiresAt: new Date(Date.now() - 5000)
      });
      await seedAttempt('accepted', jAccepted, {
        eventId: evtAccepted,
        status: 'accepted_by_provider',
        providerMessageId: `${RUN_PREFIX}-accepted-msg`,
        completedAt: new Date(Date.now() - 6000)
      });

      const jAmbiguous = await seedJob('no-resend-ambiguous', 'Sending');
      const evtAmbiguous = await seedEvent('no-resend-ambiguous', jAmbiguous, {
        status: 'claimed',
        claimedBy: `${RUN_PREFIX}-dead-worker-2`,
        leaseExpiresAt: new Date(Date.now() - 5000)
      });
      await seedAttempt('ambiguous', jAmbiguous, {
        eventId: evtAmbiguous,
        status: 'ambiguous',
        error: 'SMTP timeout after DATA command',
        completedAt: new Date(Date.now() - 6000)
      });

      await db.recoverExpiredScheduledEvents();

      const evtAccAfter = await nativeDb.collection('scheduledevents').findOne({ eventId: evtAccepted });
      const jobAccAfter = await nativeDb.collection('jobs').findOne({ jobId: jAccepted });
      assert.strictEqual(evtAccAfter.status, 'processed', 'Accepted event must settle as processed, never pending');
      assert.strictEqual(jobAccAfter.status, 'Email sent');

      const evtAmbAfter = await nativeDb.collection('scheduledevents').findOne({ eventId: evtAmbiguous });
      const jobAmbAfter = await nativeDb.collection('jobs').findOne({ jobId: jAmbiguous });
      assert.strictEqual(evtAmbAfter.status, 'ambiguous', 'Ambiguous event must settle as ambiguous, never pending');
      assert.strictEqual(jobAmbAfter.status, 'Ambiguous');

      // Re-running cron must NOT create any new EmailAttempt for accepted/ambiguous jobs
      const preCronAcc = await nativeDb.collection('emailattempts').countDocuments({ jobId: jAccepted });
      const preCronAmb = await nativeDb.collection('emailattempts').countDocuments({ jobId: jAmbiguous });
      const postRecoveryCron = await apiCall(workers[0].port, 'POST', '/api/cron/dispatch-due', {}, CRON_KEY);
      assert.strictEqual(postRecoveryCron.status, 200);
      const postCronAcc = await nativeDb.collection('emailattempts').countDocuments({ jobId: jAccepted });
      const postCronAmb = await nativeDb.collection('emailattempts').countDocuments({ jobId: jAmbiguous });
      assert.strictEqual(postCronAcc, preCronAcc, 'Accepted job must NEVER be auto-resent');
      assert.strictEqual(postCronAmb, preCronAmb, 'Ambiguous job must NEVER be auto-resent');
      console.log('PASS: Historical retention, append-only EmailAttempt, and no auto-resend for accepted/ambiguous');

      console.log('\nJF-140 / JF-140B Dual-Process MongoDB Verification: ALL PASSED');
    } finally {
      for (const w of workers) w.child.kill('SIGTERM');
      // Clean up ONLY documents created by this run (never drop collections or databases)
      if (createdJobIds.length) {
        await nativeDb.collection('jobs').deleteMany({ jobId: { $in: createdJobIds } }).catch(() => {});
        await nativeDb.collection('applications').deleteMany({ jobId: { $in: createdJobIds } }).catch(() => {});
        await nativeDb.collection('activitylogs').deleteMany({ entityId: { $in: createdJobIds } }).catch(() => {});
      }
      if (createdEventIds.length || createdJobIds.length) {
        await nativeDb.collection('scheduledevents').deleteMany({
          $or: [
            { eventId: { $in: createdEventIds } },
            { jobId: { $in: createdJobIds } }
          ]
        }).catch(() => {});
      }
      if (createdAttemptIds.length || createdJobIds.length) {
        await nativeDb.collection('emailattempts').deleteMany({
          $or: [
            { attemptId: { $in: createdAttemptIds } },
            { jobId: { $in: createdJobIds } }
          ]
        }).catch(() => {});
      }
      await mongoose.disconnect().catch(() => {});
    }
  })().catch(err => {
    console.error('JF-140 FAILED:', err.message);
    process.exit(1);
  });
}
