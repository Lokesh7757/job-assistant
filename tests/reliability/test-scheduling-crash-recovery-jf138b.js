const assert = require('assert');
const { isolateTestStore } = require('../helpers/testStore');

isolateTestStore();
const TEST_APP_KEY = 'test-jf138b-api-key-1234567890';
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = '';
process.env.APP_API_KEY = TEST_APP_KEY;
process.env.SCHEDULER_ENABLED = 'false';

const app = require('../../server');
const { db, initDatabase } = require('../../db');

async function run() {
  await initDatabase();
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;

  const scheduleReq = async (jobId, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/jobs/${jobId}/schedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_APP_KEY}` },
      body: JSON.stringify(body)
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };

  let passed = 0;
  const check = async (name, fn) => {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  };

  try {
    await check('1. Crash after reservation claim before ScheduledEvent creation recovers cleanly', async () => {
      const jobId = 'jf138b-orphan-res';
      await db.saveJob({
        id: jobId,
        jobId,
        status: 'Needs review',
        source: 'manual',
        recipient: 'hr@example.invalid',
        selectedProfileId: 'fullstack',
        selectedResumeFile: 'Lokesh_Khankari.pdf',
        parsed: { title: 'Backend Engineer', company: 'OrphanCo', location: 'Pune', email: 'hr@example.invalid' },
        emailDraft: { subject: 'Backend Engineer Application', body: 'Hello team.' }
      });

      await db.createScheduledEvent({
        eventId: 'evt-hist-cancelled',
        jobId,
        scheduledAt: new Date(Date.now() - 86400000).toISOString(),
        status: 'cancelled'
      });

      const claimed = await db.claimJobForSchedule(jobId, { schedulePreviousStatus: 'Needs review' }, -1000);
      assert.ok(claimed);
      assert.strictEqual(claimed.status, 'Scheduled');

      const recoveredCount = await db.recoverExpiredScheduledEvents();
      assert.ok(recoveredCount >= 1);

      const recoveredJob = await db.getJobById(jobId);
      assert.ok(recoveredJob, 'Recovery must never delete the Job document');
      assert.strictEqual(recoveredJob.status, 'Needs review');
      assert.strictEqual(recoveredJob.scheduledAt, null);
      assert.strictEqual(recoveredJob.scheduleReservationExpiresAt, null);
      assert.ok(/expired/i.test(recoveredJob.failureReason || ''));

      const futureIso = new Date(Date.now() + 3600000).toISOString();
      const retryRes = await scheduleReq(jobId, { scheduledAt: futureIso });
      assert.strictEqual(retryRes.status, 200);
      const afterRetry = await db.getJobById(jobId);
      assert.strictEqual(afterRetry.status, 'Scheduled');
      assert.strictEqual(afterRetry.scheduleReservationExpiresAt, null);
    });

    await check('2. Recovery with existing pending event preserves Scheduled and clears expiry', async () => {
      const jobId = 'jf138b-pending-res';
      await db.saveJob({
        id: jobId,
        jobId,
        status: 'Saved',
        source: 'manual',
        recipient: 'hr@example.invalid',
        selectedProfileId: 'fullstack',
        selectedResumeFile: 'Lokesh_Khankari.pdf',
        parsed: { title: 'Frontend Engineer', company: 'PendingCo', location: 'Pune', email: 'hr@example.invalid' },
        emailDraft: { subject: 'Frontend Application', body: 'Hello team.' }
      });

      await db.claimJobForSchedule(jobId, { schedulePreviousStatus: 'Saved' }, -1000);
      await db.createScheduledEvent({
        eventId: 'evt-pending-138b',
        jobId,
        scheduledAt: new Date(Date.now() + 3600000).toISOString(),
        status: 'pending'
      });

      await db.recoverExpiredScheduledEvents();
      const job = await db.getJobById(jobId);
      assert.strictEqual(job.status, 'Scheduled');
      assert.strictEqual(job.scheduleReservationExpiresAt, null);
    });

    await check('3. Recovery with existing claimed event (active lease) preserves Scheduled and clears expiry', async () => {
      const jobId = 'jf138b-claimed-res';
      await db.saveJob({
        id: jobId,
        jobId,
        status: 'Saved',
        source: 'manual',
        recipient: 'hr@example.invalid',
        selectedProfileId: 'fullstack',
        selectedResumeFile: 'Lokesh_Khankari.pdf',
        parsed: { title: 'API Engineer', company: 'ClaimedCo', location: 'Pune', email: 'hr@example.invalid' },
        emailDraft: { subject: 'API Application', body: 'Hello team.' }
      });

      await db.claimJobForSchedule(jobId, { schedulePreviousStatus: 'Saved' }, -1000);
      await db.createScheduledEvent({
        eventId: 'evt-claimed-138b',
        jobId,
        scheduledAt: new Date(Date.now() - 5000).toISOString(),
        status: 'claimed',
        claimedBy: 'active-worker',
        leaseExpiresAt: new Date(Date.now() + 60000).toISOString()
      });

      await db.recoverExpiredScheduledEvents();
      const job = await db.getJobById(jobId);
      assert.strictEqual(job.status, 'Scheduled');
      assert.strictEqual(job.scheduleReservationExpiresAt, null);
    });

    await check('4. Recovery never deletes historical Job or cancelled/processed ScheduledEvents', async () => {
      const job = await db.getJobById('jf138b-orphan-res');
      assert.ok(job);
      const due = await db.getDueScheduledEvents();
      assert.ok(Array.isArray(due));
      // Verify cancelled event is still present in local store
      const fs = require('fs');
      const data = JSON.parse(fs.readFileSync(process.env.JOBFLOW_TEST_DATA_FILE, 'utf8'));
      const hist = (data.scheduledEvents || []).find(e => e.eventId === 'evt-hist-cancelled');
      assert.ok(hist && hist.status === 'cancelled', 'Historical cancelled event must remain untouched');
    });

    console.log(`\nJF-138 Part B/C scheduling reservation recovery: ${passed}/4 PASSED`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
