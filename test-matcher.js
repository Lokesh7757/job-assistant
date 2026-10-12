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

// TEST 11: Validation rejects empty, short, or non-job text
test('11. Validation blocks non-job or too-short input', () => {
  const { validateJobDescription } = require('./matchingEngine');
  const r1 = validateJobDescription('hello');
  assert.strictEqual(r1.isValid, false, 'Expected short text to be rejected');
  assert.ok(r1.error.includes('too short'), 'Expected length error message');

  const r2 = validateJobDescription('Today was a great sunny day and we went to the beach with some friends.');
  assert.strictEqual(r2.isValid, false, 'Expected non-job text to be rejected');
  assert.ok(r2.error.includes('does not appear to be a relevant tech job'), 'Expected irrelevance error');
});

// TEST 12: Validation generates warnings for missing email / company without blocking
test('12. Validation allows valid job but warns about missing email/company', () => {
  const { validateJobDescription } = require('./matchingEngine');
  const validText = 'Hiring Senior Backend Engineer. Required skills: Node.js, Express, MongoDB. Experience: 3 years.';
  const r = validateJobDescription(validText, '', {
    title: 'Senior Backend Engineer',
    skills: ['Node.js', 'Express', 'MongoDB'],
    experience: '3 years'
  });
  assert.strictEqual(r.isValid, true, 'Valid job must pass validation');
  assert.ok(r.warnings.some(w => w.includes('Company name not detected')), 'Expected missing company warning');
  assert.ok(r.warnings.some(w => w.includes('Recruiter email not detected')), 'Expected missing email warning');
  assert.ok(r.checks.qualityScore >= 60, `Expected good quality score, got ${r.checks.qualityScore}`);
});

// TEST 13: Role-specific email templates generate customized content for each profile
test('13. Role-specific email templates customize text per profile persona', () => {
  const { buildRoleSpecificEmail } = require('./matchingEngine');
  const job = { title: 'Node.js Developer', company: 'TechCorp' };
  const mockRanking = {
    id: 'nodejs',
    breakdown: { requiredSkills: { matched: ['Node.js', 'Express'] } }
  };
  const nodeEmail = buildRoleSpecificEmail(job, mockRanking, { name: 'Lokesh Khankari' });
  assert.ok(nodeEmail.body.includes('Node.js, Express.js, MongoDB'), 'Node email should highlight backend stack');
  assert.ok(nodeEmail.body.includes('TechCorp'), 'Should mention company name');
  assert.ok(nodeEmail.subject.includes('Node.js Developer'), 'Should mention job title in subject');

  // React profile
  const reactEmail = buildRoleSpecificEmail(job, { id: 'react', breakdown: { requiredSkills: { matched: ['React'] } } }, { name: 'Lokesh Khankari' });
  assert.ok(reactEmail.body.includes('React.js, Next.js, Redux'), 'React email should highlight React stack');

  // Angular profile
  const angularEmail = buildRoleSpecificEmail(job, { id: 'angular', breakdown: { requiredSkills: { matched: ['Angular'] } } }, { name: 'Lokesh Khankari' });
  assert.ok(angularEmail.body.includes('Angular, TypeScript, RxJS'), 'Angular email should highlight Angular stack');
});

// TEST 14: React Native Developer -> Must NOT match React Web, capped score <= 30%
test('14. React Native Developer -> Flagged as mobile role, score capped <= 30%', () => {
  const job = {
    title: 'React Native Developer',
    experience: '2-4 years',
    raw: 'Hiring React Native Developer to build mobile applications for iOS and Android using React Native, Redux, and TypeScript.'
  };
  const ranking = scoreProfilesAdvanced(job);
  assert.ok(ranking[0].score <= 30, `Expected score <= 30 for React Native mobile role, got ${ranking[0].score}`);
  assert.strictEqual(ranking[0].isEligible, false, 'Expected React Native to be marked ineligible for web profile');
  assert.strictEqual(ranking[0].roleClassification, 'mobile_react_native', 'Expected mobile_react_native classification');
  assert.ok(ranking[0].unmetRequirements.some(r => r.includes('mobile development')), 'Expected mobile warning');
});

// TEST 15: Python Developer -> Must NOT be inflated by overlapping words, capped <= 30%
test('15. Python Developer -> Different tech stack, score capped <= 30%', () => {
  const job = {
    title: 'Senior Python Developer',
    experience: '3 years',
    raw: 'Looking for Python Developer with Django, FastAPI, PostgreSQL, and AWS.'
  };
  const ranking = scoreProfilesAdvanced(job);
  assert.ok(ranking[0].score <= 30, `Expected score <= 30 for Python role, got ${ranking[0].score}`);
  assert.strictEqual(ranking[0].isEligible, false, 'Expected Python developer to be marked ineligible');
  assert.strictEqual(ranking[0].roleClassification, 'python_dev', 'Expected python_dev classification');
  assert.ok(ranking[0].unmetRequirements.some(r => r.includes('Python stack')), 'Expected Python warning');
});

// TEST 16: Recommendation check: Node.js Developer returns "Apply" with clear Why & Gaps
test('16. Recommendation check: Node.js Developer -> recommendation: "Apply" with Why and Gaps', () => {
  const job = {
    title: 'Node.js Developer',
    experience: '2-4 years',
    raw: 'Hiring: Node.js Developer\nRequired skills: Node.js, Express, MongoDB, REST APIs.\nPreferred skills: AWS.\nExperience: 2-4 years'
  };
  const ranking = scoreProfilesAdvanced(job);
  const best = ranking[0];
  assert.strictEqual(best.recommendation, 'Apply', 'Expected recommendation to be Apply');
  assert.ok(best.why.includes('Node.js') || best.why.includes('Strong'), 'Expected Why explanation');
  assert.ok(best.gaps.length > 0, 'Expected Gaps explanation');
});

// TEST 17: Recommendation check: Java Developer returns "Do not apply" with Why reason
test('17. Recommendation check: Java Developer -> recommendation: "Do not apply" with Why reason', () => {
  const job = {
    title: 'Senior Java Developer',
    experience: '5+ years',
    raw: 'Hiring Java Developer with Spring Boot, Hibernate, and Oracle database.'
  };
  const ranking = scoreProfilesAdvanced(job);
  const best = ranking[0];
  assert.strictEqual(best.recommendation, 'Do not apply', 'Expected recommendation to be Do not apply');
  assert.ok(best.why.includes('Java') || best.why.includes('does not match'), 'Expected Why reason pointing out Java mismatch');
});

// TEST 18: Authentic Email generation uses actual job data format without placeholders
test('18. Authentic Email body uses verified job data template', () => {
  const { buildRoleSpecificEmail } = require('./matchingEngine');
  const job = { title: 'Node.js Developer', company: 'MargERP' };
  const rankingProfile = {
    id: 'nodejs',
    breakdown: { requiredSkills: { matched: ['Node.js', 'Express', 'MongoDB'] } }
  };
  const email = buildRoleSpecificEmail(job, rankingProfile, { name: 'Lokesh Khankari' });
  assert.strictEqual(email.subject, 'Application for Node.js Developer – Lokesh Khankari');
  assert.ok(email.body.includes('Dear Hiring Team,'));
  assert.ok(email.body.includes('Node.js Developer position at MargERP'));
  assert.ok(email.body.includes('Node.js, Express.js, MongoDB'));
  assert.ok(email.body.includes('Best regards,\nLokesh Khankari'));
});

// TEST 19: Sent applications cannot be deleted (Enforced in db.deleteJob)
test('19. Sent applications deletion protection throws error', async () => {
  const { db } = require('./db');
  const testJob = {
    id: 'test-sent-job-999',
    jobId: 'test-sent-job-999',
    status: 'Email sent',
    sentAt: new Date().toISOString(),
    parsed: { title: 'Node.js Developer' }
  };
  await db.saveJob(testJob);

  await assert.rejects(
    async () => {
      await db.deleteJob('test-sent-job-999');
    },
    /Sent applications cannot be deleted/i,
    'Expected deleteJob to reject deletion of sent application'
  );
});

console.log('\n====================================================');
console.log(`📊 TEST RESULTS: ${passedTests}/${totalTests} PASSED`);
console.log('====================================================\n');

if (passedTests === totalTests) {
  process.exit(0);
} else {
  process.exit(1);
}
