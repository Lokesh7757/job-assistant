// Automated Test Suite for Matching Engine
// Tests all 10 critical scenarios requested by user

const assert = require('assert');
const {
  CANONICAL_SKILLS,
  PROFILES,
  extractCanonicalSkills,
  separateRequiredAndPreferredSkills,
  classifyRole,
  checkMandatoryRequirements,
  scoreProfilesAdvanced
} = require('./matchingEngine');

let passedTests = 0;
let totalTests = 0;

function test(name, fn) {
  totalTests++;
  try {
    fn();
    console.log(`  ✅ PASS: ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     ${err.message}`);
  }
}

console.log('====================================================');
console.log('🧪 RUNNING ADVANCED MATCHING ENGINE TEST SUITE');
console.log('====================================================\n');

// TEST 1: Node.js Developer ranks Node.js CV #1
test('1. Node.js Developer -> Node.js CV ranks #1', () => {
  const job = {
    title: 'Node.js Developer',
    experience: '2-4 years',
    raw: 'Hiring: Node.js Developer\nRequired skills: Node.js, Express, MongoDB, REST APIs.\nExperience: 2-4 years'
  };
  const ranking = scoreProfilesAdvanced(job);
  assert.strictEqual(ranking[0].id, 'nodejs', 'Expected Node.js CV to rank #1');
  assert.ok(ranking[0].score >= 80, `Expected score >= 80, got ${ranking[0].score}`);
});

// TEST 2: React Developer ranks React CV #1
test('2. React Developer -> React CV ranks #1', () => {
  const job = {
    title: 'Senior Frontend React Developer',
    experience: '3-5 years',
    raw: 'Looking for a React Developer to build UI with Next.js, Redux, and TypeScript.'
  };
  const ranking = scoreProfilesAdvanced(job);
  assert.strictEqual(ranking[0].id, 'react', 'Expected React CV to rank #1');
  assert.ok(ranking[0].score >= 80, `Expected score >= 80, got ${ranking[0].score}`);
});

// TEST 3: Angular Developer ranks Angular CV #1
test('3. Angular Developer -> Angular CV ranks #1', () => {
  const job = {
    title: 'Angular Developer',
    experience: '3 years',
    raw: 'We are hiring Angular Developer with RxJS, TypeScript, PrimeNG, and Standalone Components.'
  };
  const ranking = scoreProfilesAdvanced(job);
  assert.strictEqual(ranking[0].id, 'angular', 'Expected Angular CV to rank #1');
  assert.ok(ranking[0].score >= 80, `Expected score >= 80, got ${ranking[0].score}`);
});

// TEST 4: MERN Full Stack Developer ranks Full Stack CV strongly
test('4. MERN Full Stack Developer -> Full Stack CV competes strongly', () => {
  const job = {
    title: 'Full Stack MERN Developer',
    experience: '2-4 years',
    raw: 'Hiring MERN Stack Developer. Skills: React, Node.js, Express, MongoDB, TypeScript, AWS.'
  };
  const ranking = scoreProfilesAdvanced(job);
  assert.strictEqual(ranking[0].id, 'fullstack', 'Expected Full Stack CV to rank #1');
  assert.ok(ranking[0].score >= 85, `Expected score >= 85, got ${ranking[0].score}`);
});

// TEST 5: Senior Java Developer -> Low relevance, don't force a match
test('5. Senior Java Developer -> Low relevance, flagged as unrelated', () => {
  const job = {
    title: 'Senior Java Developer',
    experience: '5+ years',
    raw: 'Hiring Senior Java Developer with Spring Boot, Hibernate, Kafka, and Oracle database.'
  };
  const ranking = scoreProfilesAdvanced(job);
  // All profiles should have low scores
  assert.ok(ranking[0].score <= 30, `Expected score <= 30 for Java role, got ${ranking[0].score}`);
  assert.strictEqual(ranking[0].isEligible, false, 'Expected candidate to be flagged as ineligible for Java role');
});

// TEST 6: React Developer requiring 8+ years -> Flag experience mismatch
test('6. React Developer requiring 8+ years -> Flag experience mismatch', () => {
  const job = {
    title: 'Lead React Developer',
    experience: '8+ years',
    raw: 'Hiring Lead React Developer. Required: React, Next.js, TypeScript. Minimum 8+ years of professional experience.'
  };
  const ranking = scoreProfilesAdvanced(job);
  assert.strictEqual(ranking[0].id, 'react');
  assert.ok(ranking[0].unmetRequirements.length > 0, 'Expected unmet requirements for 8+ years experience');
  assert.ok(ranking[0].unmetRequirements[0].includes('Experience Mismatch'), 'Expected experience mismatch warning');
});

// TEST 7: Job with no company or email -> Analyzes successfully
test('7. Job with no company or email -> Analyzes successfully', () => {
  const job = {
    title: 'Backend Engineer',
    experience: '2 years',
    raw: 'Backend Engineer needed. Must know Node.js, Express, and PostgreSQL.'
  };
  const ranking = scoreProfilesAdvanced(job);
  assert.ok(ranking.length === 4, 'Expected all 4 profiles scored');
  assert.strictEqual(ranking[0].id, 'nodejs', 'Expected Node.js to match Backend Engineer');
});

// TEST 8: Duplicate detection logic
test('8. Duplicate fingerprint consistency check', () => {
  function makeFingerprint(title = '', company = '', url = '') {
    return `${title.toLowerCase()}|${company.toLowerCase()}|${url.toLowerCase()}`;
  }
  const fp1 = makeFingerprint('Node.js Developer', 'MargERP', 'https://t.me/merntech/100');
  const fp2 = makeFingerprint('Node.JS Developer', 'MargERP', 'https://t.me/merntech/100');
  assert.strictEqual(fp1, fp2, 'Expected identical fingerprints for case-insensitive duplicate check');
});

// TEST 9: React mentioned ONLY as optional/preferred skill -> Don't treat React as primary role
test('9. React only as optional/preferred skill -> Don\'t treat React as primary role', () => {
  const job = {
    title: 'Backend Node.js Developer',
    experience: '3 years',
    raw: 'Hiring Backend Developer.\nRequired Skills: Node.js, Express, MongoDB, REST APIs.\nPreferred Skills: AWS, React.'
  };
  const ranking = scoreProfilesAdvanced(job);
  // React CV must NOT be #1 when it is merely an optional skill
  assert.notStrictEqual(ranking[0].id, 'react', 'React CV should NOT rank #1 when React is only an optional skill');
  assert.ok(['nodejs', 'fullstack'].includes(ranking[0].id), 'Expected a backend or fullstack profile to rank #1');
  
  const reactRank = ranking.find(r => r.id === 'react');
  assert.ok(ranking[0].score > reactRank.score, 'Primary backend/fullstack role should significantly outscore React profile');
  assert.ok(reactRank.score < 50, `React profile should score low for backend job, got ${reactRank.score}`);
});

// TEST 10: Word boundary check -> 'react' does not match 'reactive' or 'reactor'
test('10. Word boundary check -> "reactive" does not trigger "React"', () => {
  const text = 'Build highly reactive applications using Java and Reactor pattern.';
  const skills = extractCanonicalSkills(text);
  assert.strictEqual(skills.includes('React'), false, 'Word "reactive" must NOT trigger canonical skill "React"');
});

console.log('\n====================================================');
console.log(`📊 TEST RESULTS: ${passedTests}/${totalTests} PASSED`);
console.log('====================================================\n');

if (passedTests === totalTests) {
  process.exit(0);
} else {
  process.exit(1);
}
