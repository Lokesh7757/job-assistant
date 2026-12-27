const assert = require('assert');
require('../helpers/testStore').isolateTestStore();
process.env.MONGODB_URI = '';
const app = require('../../server');
const { db, initDatabase } = require('../../db');

async function run() {
  await initDatabase();
  const job = id => ({ id, parsed: { title: 'Node.js Developer', company: 'Example' },
    status: 'Sending', recipient: 'recruiter@example.invalid', selectedProfileId: 'nodejs',
    emailDraft: { subject: 'Application', body: 'Synthetic test draft' } });
  let sends = 0;
  const transport = sendMail => app.setSmtpTransportForTests({ sendMail: async (...args) => { sends++; return sendMail(...args); } });
  try {
    transport(async () => ({ messageId: 'fixture-accepted', response: '250 accepted' }));
    await app.sendEmailForJob(job('accepted'), { eventId: 'accepted' });
    assert.strictEqual((await db.findLatestAttemptForEvent('accepted')).status, 'accepted_by_provider');

    transport(async () => { throw Object.assign(new Error('Rejected'), { responseCode: 550 }); });
    await assert.rejects(app.sendEmailForJob(job('rejected'), { eventId: 'rejected' }));
    const first = await db.findLatestAttemptForEvent('rejected');
    assert.strictEqual(first.status, 'confirmed_failure');
    transport(async () => ({ messageId: 'fixture-retry', response: '250 accepted' }));
    await app.sendEmailForJob(job('rejected'), { eventId: 'rejected', attemptNumber: 2, authorizedRetry: true });
    assert.notStrictEqual((await db.findLatestAttemptForEvent('rejected')).attemptId, first.attemptId);
    assert.strictEqual((await db.getEmailAttempts(first.attemptId)).at(-1).status, 'confirmed_failure');

    transport(async () => { throw new Error('Timeout after sending'); });
    await assert.rejects(app.sendEmailForJob(job('timeout'), { eventId: 'timeout' }));
    assert.strictEqual((await db.findLatestAttemptForEvent('timeout')).status, 'ambiguous');
    const before = sends;
    await assert.rejects(app.sendEmailForJob(job('timeout'), { eventId: 'timeout' }));
    assert.strictEqual(sends, before);

    transport(async () => ({ messageId: 'fixture-db-failure', response: '250 accepted' }));
    const finish = db.finishEmailAttempt;
    db.finishEmailAttempt = async () => { throw new Error('Simulated persistence failure'); };
    try {
      await assert.rejects(app.sendEmailForJob(job('db-failure'), { eventId: 'db-failure' }));
    } finally { db.finishEmailAttempt = finish; }
    assert.strictEqual((await db.findLatestAttemptForEvent('db-failure')).status, 'in_flight');
    const afterFailure = sends;
    await assert.rejects(app.sendEmailForJob(job('db-failure'), { eventId: 'db-failure' }));
    assert.strictEqual(sends, afterFailure);
    console.log('Delivery workflow tests: 4/4 passed (acceptance, retry, ambiguity, persistence failure)');
  } finally { app.resetSmtpTransport(); }
}

run().catch(err => { console.error(err); process.exitCode = 1; });
