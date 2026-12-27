const assert = require('assert');

process.env.NODE_ENV = 'test';
process.env.SCHEDULER_ENABLED = 'false';
const app = require('../../server');

let passed = 0;
const tests = [
  ['Canonical LinkedIn URL retains its meaningful slug and job ID', () => {
    const id = '99887766a1bb';
    const canonical = `https://linkedin.com/jobs/view/node-developer-at-acme-${id}`;
    const input = `https://www.linkedin.com/jobs/view/node-developer-at-acme-${id}/?trackingId=abc&utm_source=share#apply`;
    assert.strictEqual(app.normalizeJobUrl(input), canonical);
  }],
  ['www, regional hosts, tracking parameters, fragments, and trailing slashes normalize consistently', () => {
    const path = '/jobs/view/node-developer-at-acme-99887766a1bb/';
    const first = `https://www.linkedin.com${path}?trk=feed&refId=one&trackingId=two&lipi=three#apply`;
    const second = `http://in.linkedin.com${path}?TRK=other&REFID=other&TRACKINGID=other&LIPI=other&utm_campaign=test#details`;
    assert.strictEqual(app.normalizeJobUrl(first), app.normalizeJobUrl(second));
  }],
  ['Meaningful query parameters remain while tracking parameters and fragments are removed', () => {
    const url = 'https://linkedin.com/jobs/view/node-developer-at-acme-99887766a1bb/?position=1&trackingId=abc#apply';
    assert.strictEqual(
      app.normalizeJobUrl(url),
      'https://linkedin.com/jobs/view/node-developer-at-acme-99887766a1bb?position=1'
    );
  }],
  ['Slugged and ID-only LinkedIn URLs share a fingerprint for the same complete ID', () => {
    const job = { title: 'Node.js Developer', company: 'Acme' };
    const slugged = 'https://www.linkedin.com/jobs/view/node-developer-at-acme-99887766a1bb?trk=feed';
    const idOnly = 'https://linkedin.com/jobs/view/99887766a1bb?lipi=tracking';
    assert.strictEqual(app.buildJobFingerprint(job, slugged), app.buildJobFingerprint(job, idOnly));
  }],
  ['Different LinkedIn job IDs remain distinct', () => {
    const job = { title: 'Node.js Developer', company: 'Acme' };
    const first = 'https://linkedin.com/jobs/view/node-developer-at-acme-99887766a1bb';
    const second = 'https://linkedin.com/jobs/view/node-developer-at-acme-99887766a1bc';
    assert.notStrictEqual(app.buildJobFingerprint(job, first), app.buildJobFingerprint(job, second));
  }]
];

for (const [name, run] of tests) {
  try {
    run();
    passed++;
    console.log(`  ✅ PASS: ${name}`);
  } catch (error) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     ${error.message}`);
  }
}

console.log(`URL normalization tests: ${passed}/${tests.length} passed`);
if (passed !== tests.length) process.exitCode = 1;
