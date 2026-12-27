const assert = require('assert');
require('../helpers/testStore').isolateTestStore();
process.env.MONGODB_URI = '';
const { db, initDatabase } = require('../../db');
const { refreshSavedRankings } = require('../../rankingRefresh');

async function run() {
  await initDatabase();
  const job = { id: 'ranking-job', status: 'Saved', selectedProfileId: 'react',
    emailDraft: { subject: 'Reviewed draft', body: 'Keep this' },
    parsed: { title: 'Node.js Developer', raw: 'Requirements: Node.js and MongoDB', company: 'Example' } };
  await db.saveJob(job);
  await db.addApplication({ appId: 'history', jobId: job.id, status: 'Email sent' });
  await db.saveCandidateProfile({ profileId: 'nodejs', verifiedAt: new Date(), skills: ['Node.js', 'MongoDB'] });
  assert.strictEqual((await refreshSavedRankings(db)).updated, 1);
  const first = await db.getJobById(job.id);
  assert.strictEqual(first.recommendedProfileId, first.ranking[0].id);
  assert.ok(first.ranking.find(p => p.id === 'nodejs').breakdown.requiredSkills.matched.includes('Node.js'));
  assert.strictEqual(first.selectedProfileId, 'react');
  assert.strictEqual(first.emailDraft.body, 'Keep this');
  assert.strictEqual((await refreshSavedRankings(db)).updated, 0);
  await db.saveCandidateProfile({ profileId: 'nodejs', verifiedAt: new Date(), skills: ['MongoDB'] });
  const update = db.updateJobRankingIfCurrent;
  db.updateJobRankingIfCurrent = async () => { throw new Error('Simulated database failure'); };
  try { assert.strictEqual((await refreshSavedRankings(db)).pending, 1); }
  finally { db.updateJobRankingIfCurrent = update; }
  assert.strictEqual((await db.getJobById(job.id)).rankingInputKey, first.rankingInputKey);
  assert.strictEqual((await refreshSavedRankings(db)).updated, 1);
  const second = await db.getJobById(job.id);
  assert.notStrictEqual(second.rankingInputKey, first.rankingInputKey);
  assert.ok(second.ranking.find(p => p.id === 'nodejs').breakdown.requiredSkills.missing.includes('Node.js'));
  assert.strictEqual((await db.getAllApplications()).find(a => a.appId === 'history').status, 'Email sent');
  assert.strictEqual(await db.updateJobRankingIfCurrent(first, first.ranking, first.rankingInputKey), false);
  console.log('Ranking refresh tests: 5/5 passed (update, idempotence, failure recovery, history, stale write)');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
