const assert = require('assert');
const {
  ALLOWED_LIMITS,
  parsePaginationParams,
  buildPaginationMeta,
  normalizeSort,
  matchesJobFilters,
  compareJobs,
  hasPaginationQuery
} = require('../../pagination');

function makeJobs(count) {
  const companies = ['Acme Labs', 'Beta Systems', 'CloudCorp', 'Delta Soft', 'Echo Tech'];
  const locations = ['Remote', 'Bangalore', 'Pune', 'Hyderabad', 'Mumbai'];
  const experiences = ['1-3 years', '2-4 years', '3-5 years', '4-6 years'];
  return Array.from({ length: count }, (_, i) => ({
    id: `job-${String(i + 1).padStart(3, '0')}`,
    createdAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
    status: i % 3 === 0 ? 'Saved' : i % 3 === 1 ? 'Needs review' : 'Email sent',
    selectedProfileId: i % 2 === 0 ? 'fullstack' : 'nodejs',
    parsed: {
      title: i % 2 === 0 ? 'Full Stack Developer' : 'Node.js Developer',
      company: companies[i % companies.length],
      location: locations[i % locations.length],
      experience: experiences[i % experiences.length],
      skills: i % 2 === 0 ? ['React', 'Node.js'] : ['Node.js', 'MongoDB']
    },
    ranking: [{
      id: i % 2 === 0 ? 'fullstack' : 'nodejs',
      score: (i * 17) % 101,
      recommendation: i % 2 === 0 ? 'Apply' : 'Do not apply'
    }]
  }));
}

// 1. Parameter parsing & invalid values
assert.deepStrictEqual(ALLOWED_LIMITS, [10, 20, 50]);
assert.deepStrictEqual(parsePaginationParams({}), { page: 1, limit: 10 });
assert.deepStrictEqual(parsePaginationParams({ page: '0', limit: '25' }), { page: 1, limit: 10 });
assert.deepStrictEqual(parsePaginationParams({ page: '-5', limit: '50' }), { page: 1, limit: 50 });
assert.deepStrictEqual(parsePaginationParams({ page: 'abc', limit: '20' }), { page: 1, limit: 20 });
assert.strictEqual(hasPaginationQuery({}), false);
assert.strictEqual(hasPaginationQuery({ page: '1' }), true);
assert.strictEqual(hasPaginationQuery({ search: 'react' }), true);

// 2. Empty database
const emptyMeta = buildPaginationMeta({ page: 1, limit: 10, total: 0 });
assert.deepStrictEqual(emptyMeta, {
  page: 1, limit: 10, total: 0, totalPages: 1, hasPrev: false, hasNext: false, from: 0, to: 0, skip: 0
});

// 3. Exactly 10, 11, and 50 records
const m10 = buildPaginationMeta({ page: 1, limit: 10, total: 10 });
assert.strictEqual(m10.totalPages, 1);
assert.strictEqual(m10.from, 1);
assert.strictEqual(m10.to, 10);
assert.strictEqual(m10.hasNext, false);

const m11p2 = buildPaginationMeta({ page: 2, limit: 10, total: 11 });
assert.strictEqual(m11p2.totalPages, 2);
assert.strictEqual(m11p2.from, 11);
assert.strictEqual(m11p2.to, 11);
assert.strictEqual(m11p2.hasPrev, true);
assert.strictEqual(m11p2.hasNext, false);

const m50 = buildPaginationMeta({ page: 1, limit: 50, total: 50 });
assert.strictEqual(m50.totalPages, 1);
assert.strictEqual(m50.from, 1);
assert.strictEqual(m50.to, 50);

// 4. Out-of-range page clamping (e.g., after record deletion between requests)
const deletedMeta = buildPaginationMeta({ page: 5, limit: 10, total: 20 });
assert.strictEqual(deletedMeta.page, 2);
assert.strictEqual(deletedMeta.from, 11);
assert.strictEqual(deletedMeta.to, 20);
assert.strictEqual(deletedMeta.hasNext, false);

// 5. Search + combined filters
const dataset = makeJobs(50);
const filtered = dataset.filter(j => matchesJobFilters(j, {
  search: 'Acme',
  recommendation: 'Apply',
  profile: 'fullstack',
  location: 'Remote',
  experience: '1-3'
}));
assert.ok(filtered.length > 0);
assert.ok(filtered.every(j =>
  j.parsed.company === 'Acme Labs' &&
  j.ranking[0].recommendation === 'Apply' &&
  j.parsed.location === 'Remote'
));

// 6. Stable sorting across pages
const byLatest = [...dataset].sort(compareJobs('latest'));
assert.strictEqual(byLatest[0].id, 'job-050');
assert.strictEqual(byLatest[49].id, 'job-001');

const byScore = [...dataset].sort(compareJobs('score'));
assert.ok(byScore[0].ranking[0].score >= byScore[1].ranking[0].score);
assert.ok(byScore[48].ranking[0].score >= byScore[49].ranking[0].score);

const byCompany = [...dataset].sort(compareJobs('company'));
assert.strictEqual(byCompany[0].parsed.company, 'Acme Labs');
assert.strictEqual(byCompany[49].parsed.company, 'Echo Tech');
assert.strictEqual(normalizeSort('highest_match'), 'score');
assert.strictEqual(normalizeSort('company_asc'), 'company');

console.log('Pagination, filtering, clamping, and stable sorting checks passed');
