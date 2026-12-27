const assert = require('assert');
const { getPipeline, updatePipeline, addBusinessDays, todayInIndia } = require('../../applicationPipeline');
const { buildRoleSpecificEmail, scoreProfilesAdvanced } = require('../../matchingEngine');

const tests = [];
const test = (name, run) => tests.push([name, run]);
const now = new Date('2026-12-18T10:00:00Z');

test('Legacy delivery acceptance does not imply an application status', () => {
  assert.strictEqual(getPipeline({ status: 'Email sent' }).stage, 'Discovered');
  assert.strictEqual(getPipeline({ status: 'Interview' }).stage, 'Interview');
  assert.strictEqual(getPipeline({ status: 'Not relevant' }).stage, 'Discovered');
});
test('Business-day reminders skip weekends and use India dates', () => {
  assert.strictEqual(addBusinessDays('2026-12-18', 4), '2026-12-24');
  assert.strictEqual(todayInIndia(new Date('2026-12-18T20:00:00Z')), '2026-12-19');
});
test('Application transitions append history and create a default reminder', () => {
  const ready = updatePipeline({}, { revision: 0, stage: 'Ready to Apply' }, now);
  const applied = updatePipeline({ pipeline: ready }, { revision: 1, stage: 'Applied' }, now);
  assert.strictEqual(applied.appliedAt, '2026-12-18');
  assert.strictEqual(applied.followUpAt, '2026-12-24');
  assert.strictEqual(applied.timeline.length, 2);
  assert.strictEqual(ready.timeline.length, 1);
});
test('Invalid transitions, stale revisions and invalid dates are rejected', () => {
  assert.throws(() => updatePipeline({}, { revision: 0, stage: 'Offer' }, now), /transition/);
  assert.throws(() => updatePipeline({}, { revision: 4, stage: 'Shortlisted' }, now), /Refresh/);
  assert.throws(() => updatePipeline({}, { revision: 0, followUpAt: '2026-02-30' }, now), /Dates/);
});
test('Follow-up details remain editable and history is preserved', () => {
  const first = updatePipeline({}, { revision: 0, stage: 'Shortlisted' }, now);
  const second = updatePipeline({ pipeline: first }, { revision: 1, notes: 'Discuss role', followUpBusinessDays: 5 }, now);
  assert.strictEqual(second.timeline.length, 2);
  assert.deepStrictEqual(second.timeline[0], first.timeline[0]);
  assert.strictEqual(second.notes, 'Discuss role');
  assert.deepStrictEqual(second.timeline[1].changes.find(c => c.field === 'notes'), { field: 'notes', from: '', to: 'Discuss role' });
});

test('Verified CV skills replace the baseline in matching', () => {
  const job = { title: 'Node.js Developer', raw: 'Requirements: Node.js and MongoDB' };
  const ranking = scoreProfilesAdvanced(job, undefined, [{ profileId: 'nodejs', verifiedAt: now, skills: ['MongoDB'] }]);
  const node = ranking.find(p => p.id === 'nodejs');
  assert.ok(node.breakdown.requiredSkills.matched.includes('MongoDB'));
  assert.ok(node.breakdown.requiredSkills.missing.includes('Node.js'));
  const empty = scoreProfilesAdvanced(job, undefined, [{ profileId: 'nodejs', verifiedAt: now, skills: [] }]).find(p => p.id === 'nodejs');
  assert.strictEqual(empty.recommendation, 'Do not apply');
});
test('Unverified details and unmatched skills never appear in generated drafts', () => {
  const job = { title: 'Node.js Developer', company: 'Acme' };
  const ranking = { id: 'nodejs', breakdown: { requiredSkills: { matched: ['Node.js'] } } };
  const unverified = buildRoleSpecificEmail(job, ranking, { name: 'Example', skills: ['Node.js'], projectExperience: 'Unverified project' });
  assert.ok(!unverified.body.includes('Example') && !unverified.body.includes('Unverified project') && !unverified.body.includes('My experience'));
  const verified = buildRoleSpecificEmail(job, ranking, { verifiedAt: now, name: 'Example', skills: ['Node.js', 'Angular'], projectExperience: 'Built an API.' });
  assert.ok(verified.body.includes('Node.js') && verified.body.includes('Built an API.'));
  assert.ok(!verified.body.includes('Angular'));
  assert.ok(verified.coverLetter.includes('Acme'));
});

let passed = 0;
for (const [name, run] of tests) {
  try { run(); passed++; console.log(`  PASS: ${name}`); }
  catch (err) { console.error(`  FAIL: ${name}: ${err.message}`); }
}
console.log(`Pipeline and draft tests: ${passed}/${tests.length} passed`);
if (passed !== tests.length) process.exitCode = 1;
