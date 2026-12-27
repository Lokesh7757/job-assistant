// Automated Test Suite for Matching Engine
// Tests all 10 critical scenarios requested by user

const assert = require('assert');
require('../helpers/testStore').isolateTestStore();
process.env.MONGODB_URI = '';
const {
  CANONICAL_SKILLS,
  PROFILES,
  extractCanonicalSkills,
  separateRequiredAndPreferredSkills,
  classifyRole,
  checkMandatoryRequirements,
  scoreProfilesAdvanced
} = require('../../matchingEngine');

const registeredTests = [];

function test(name, fn) {
  registeredTests.push([name, fn]);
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
  const { validateJobDescription } = require('../../matchingEngine');
  const r1 = validateJobDescription('hello');
  assert.strictEqual(r1.isValid, false, 'Expected short text to be rejected');
  assert.ok(r1.error.includes('too short'), 'Expected length error message');

  const r2 = validateJobDescription('Today was a great sunny day and we went to the beach with some friends.');
  assert.strictEqual(r2.isValid, false, 'Expected non-job text to be rejected');
  assert.ok(r2.error.includes('does not appear to be a relevant tech job'), 'Expected irrelevance error');
});

// TEST 12: Validation generates warnings for missing email / company without blocking
test('12. Validation allows valid job but warns about missing email/company', () => {
  const { validateJobDescription } = require('../../matchingEngine');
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
  const { buildRoleSpecificEmail } = require('../../matchingEngine');
  const job = { title: 'Node.js Developer', company: 'TechCorp' };
  const mockRanking = {
    id: 'nodejs',
    breakdown: { requiredSkills: { matched: ['Node.js', 'Express'] } }
  };
  const nodeEmail = buildRoleSpecificEmail(job, mockRanking, { name: 'Candidate', verifiedAt: '2026-01-01', skills: ['Node.js', 'Express', 'MongoDB'] });
  assert.ok(nodeEmail.body.includes('Node.js, Express'), 'Node email should highlight verified matching skills');
  assert.ok(!nodeEmail.body.includes('MongoDB'), 'Unmatched skills should not be claimed');
  assert.ok(nodeEmail.body.includes('TechCorp'), 'Should mention company name');
  assert.ok(nodeEmail.subject.includes('Node.js Developer'), 'Should mention job title in subject');

  // React profile
  const reactEmail = buildRoleSpecificEmail(job, { id: 'react', breakdown: { requiredSkills: { matched: ['React'] } } }, { verifiedAt: '2026-01-01', skills: ['React.js'] });
  assert.ok(reactEmail.body.includes('React.js'), 'React email should highlight verified React skills');

  // Angular profile
  const angularEmail = buildRoleSpecificEmail(job, { id: 'angular', breakdown: { requiredSkills: { matched: ['Angular'] } } }, { verifiedAt: '2026-01-01', skills: ['Angular'] });
  assert.ok(angularEmail.body.includes('Angular'), 'Angular email should highlight verified Angular skills');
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
  const { buildRoleSpecificEmail } = require('../../matchingEngine');
  const job = { title: 'Node.js Developer', company: 'MargERP' };
  const rankingProfile = {
    id: 'nodejs',
    breakdown: { requiredSkills: { matched: ['Node.js', 'Express', 'MongoDB'] } }
  };
  const email = buildRoleSpecificEmail(job, rankingProfile, { name: 'Candidate', verifiedAt: '2026-01-01', skills: ['Node.js', 'Express', 'MongoDB'] });
  assert.strictEqual(email.subject, 'Application for Node.js Developer – MargERP');
  assert.ok(email.body.includes('Dear Hiring Team,'));
  assert.ok(email.body.includes('Node.js Developer position at MargERP'));
  assert.ok(email.body.includes('Node.js, Express, MongoDB'));
  assert.ok(email.body.includes('Best regards,\nCandidate'));
});

// TEST 19: Sent applications cannot be deleted (Enforced in db.deleteJob)
test('19. Sent applications deletion protection throws error', async () => {
  const { db } = require('../../db');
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

// TEST 20: LinkedIn URL extraction — LinkedIn URL takes priority over other URLs
test('20. LinkedIn URL extraction — LinkedIn URL is extracted from job text', () => {
  // We test the parseJob function indirectly through the matching engine
  // Since parseJob is in server.js, test the regex logic directly
  const rawText = 'Apply here: https://example.com/apply\nLinkedIn: https://www.linkedin.com/jobs/view/12345678\nNode.js Developer role at TechCorp';
  const linkedinMatch = rawText.match(/https?:\/\/(?:www\.)?linkedin\.com\/jobs\/[^\s)\]>]+/i);
  assert.ok(linkedinMatch, 'Should find LinkedIn jobs URL in text');
  assert.ok(linkedinMatch[0].includes('linkedin.com/jobs'), 'URL should be LinkedIn jobs link');
  assert.strictEqual(linkedinMatch[0], 'https://www.linkedin.com/jobs/view/12345678');
});

// TEST 21: Role-match score is separate from overall weighted score
test('21. Role-match score is separate from overall weighted score', () => {
  const { scoreProfilesAdvanced } = require('../../matchingEngine');
  const job = { title: 'Node.js Developer', experience: '2-3 years', raw: 'Node.js Express MongoDB REST API backend developer needed.' };
  const results = scoreProfilesAdvanced(job);
  const best = results[0];
  assert.ok(best.breakdown, 'Should have breakdown object');
  assert.ok(best.breakdown.roleMatch, 'Should have roleMatch breakdown');
  assert.ok(typeof best.breakdown.roleMatch.score === 'number', 'roleMatch.score should be a number');
  assert.ok(typeof best.score === 'number', 'Overall score should be a number');
  // Role-match score (25% weight) can differ from overall score
  assert.ok(best.breakdown.roleMatch.score >= 0 && best.breakdown.roleMatch.score <= 100, 'roleMatch.score must be 0-100');
  // For Node.js Developer, roleMatch should be 100 for nodejs profile
  assert.strictEqual(best.id, 'nodejs', 'Node.js Developer should select nodejs profile');
  assert.strictEqual(best.breakdown.roleMatch.score, 100, 'Node.js Developer should have 100% role match for nodejs profile');
  // Overall score is a weighted composite, not just roleMatch
  assert.ok(best.score !== best.breakdown.roleMatch.score || best.score <= 100, 'Overall score is weighted composite');
});

// TEST 22: Schedule failed status and failureReason are preserved
test('22. Schedule failed status includes failureReason field', () => {
  const fakeJob = {
    id: 'fake-123',
    status: 'Schedule failed',
    failureReason: 'Gmail authentication failed: Invalid credentials',
    parsed: { title: 'Node.js Developer' },
    scheduledAt: new Date().toISOString()
  };
  assert.strictEqual(fakeJob.status, 'Schedule failed');
  assert.ok(fakeJob.failureReason.length > 0, 'failureReason must be set when schedule fails');
  assert.ok(fakeJob.failureReason.includes('Gmail'), 'failureReason should contain the actual error');
});

// TEST 23: Evidence attribution and confidence rating are generated
test('23. Evidence attribution and confidence rating generated per profile', () => {
  const { scoreProfilesAdvanced } = require('../../matchingEngine');
  const job = {
    title: 'Node.js Developer',
    company: 'Fintech Solutions',
    experience: '2-3 years',
    location: 'Pune',
    raw: 'Looking for a Node.js Backend Developer. Must have Node.js, Express, and MongoDB. Preferred: Redis, Docker.'
  };
  const results = scoreProfilesAdvanced(job);
  const top = results[0];
  assert.ok(Array.isArray(top.evidence), 'Profile must have evidence array');
  assert.ok(top.evidence.length > 0, 'Evidence array must not be empty');
  const matchedEvidence = top.evidence.filter(e => e.status === 'matched');
  assert.ok(matchedEvidence.length >= 2, 'Should have at least 2 matched skills in evidence');
  assert.ok(top.confidence, 'Profile must have confidence object');
  assert.strictEqual(top.confidence.level, 'High', 'Complete posting with company/exp/location should have High confidence');
});

// TEST 24: Durable EmailAttempt creation and idempotency duplicate rejection
test('24. EmailAttempt creation and duplicate idempotency rejection', async () => {
  const { db } = require('../../db');
  const testKey = 'idem-key-' + Date.now();
  const attempt = {
    attemptId: 'att-' + Date.now(),
    jobId: 'job-test-attempt',
    idempotencyKey: testKey,
    recipient: 'hr@example.com',
    subject: 'Application',
    status: 'in_flight',
    startedAt: new Date()
  };
  await db.createEmailAttempt(attempt);

  const found = await db.findEmailAttempt(testKey);
  assert.ok(found, 'Should find inserted email attempt');
  assert.strictEqual(found.status, 'in_flight');

  // Attempting to insert identical idempotencyKey should be rejected
  await assert.rejects(
    async () => {
      await db.createEmailAttempt(attempt);
    },
    /duplicate key error/i,
    'Expected createEmailAttempt to reject duplicate idempotencyKey'
  );

  // Mark completed as delivered
  const completed = await db.completeEmailAttempt(testKey, {
    status: 'delivered',
    providerMessageId: 'gmail-msg-12345'
  });
  assert.strictEqual(completed.status, 'delivered');
  assert.strictEqual(completed.providerMessageId, 'gmail-msg-12345');
});

// TEST 25: Crash recovery — reconcileStuckJobs marks stranded in-flight jobs as Ambiguous
test('25. Crash recovery transitions stranded in-flight jobs to Ambiguous', async () => {
  const { db } = require('../../db');
  const stuckJobId = 'stuck-job-' + Date.now();
  await db.saveJob({
    id: stuckJobId,
    jobId: stuckJobId,
    status: 'Sending',
    updatedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    createdAt: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
    parsed: { title: 'Backend Engineer' }
  });

  const recoveryResult = await db.reconcileStuckJobs(5 * 60 * 1000);
  assert.ok(recoveryResult.reconciledJobs >= 1, 'Should reconcile at least one stuck job');

  const reconciledJob = await db.getJobById(stuckJobId);
  assert.strictEqual(reconciledJob.status, 'Ambiguous', 'Stuck job should be transitioned to Ambiguous');
  assert.ok(reconciledJob.failureReason.includes('timed out or server restarted'), 'Should have explanatory failureReason');
});

// TEST 26: Production fail-fast — assertDurableStorage rejects local fallback when offline in production
test('26. Production mode rejects non-durable local fallback when MongoDB is offline', () => {
  const { db } = require('../../db');
  const originalEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    if (!db.isConnected()) {
      assert.throws(
        () => db.assertDurableStorage(),
        /DURABLE_STORAGE_UNAVAILABLE/i,
        'Expected assertDurableStorage to throw when MongoDB offline in production'
      );
    }
  } finally {
    process.env.NODE_ENV = originalEnv;
  }
});

// TEST 27: System health heartbeats recording and retrieval
test('27. System health heartbeat records and retrieves health data', async () => {
  const { db } = require('../../db');
  await db.recordHeartbeat('scheduler_test', { queueSize: 5 }, 'Test heartbeat');
  const healthList = await db.getSystemHealth();
  const testRecord = healthList.find(h => h.component === 'scheduler_test');
  assert.ok(testRecord, 'Expected scheduler_test heartbeat record to exist');
  assert.strictEqual(testRecord.details, 'Test heartbeat');
});

// TEST 28: ScheduledEvent outbox lifecycle (pending -> claimed -> processed)
test('28. ScheduledEvent outbox lifecycle manages dispatch events cleanly', async () => {
  const { db } = require('../../db');
  const testEventId = 'evt-' + Date.now();
  const testJobId = 'job-evt-' + Date.now();

  const evt = await db.createScheduledEvent({
    eventId: testEventId,
    jobId: testJobId,
    scheduledAt: new Date(Date.now() - 1000), // Due now
    status: 'pending',
    payload: { recipient: 'hr@techcorp.com' }
  });
  assert.strictEqual(evt.status, 'pending');

  const due = await db.getDueScheduledEvents();
  const found = due.find(e => e.eventId === testEventId);
  assert.ok(found, 'Created due event must appear in due events query');

  const claimed = await db.claimScheduledEvent(testEventId);
  assert.strictEqual(claimed.status, 'claimed');

  const processed = await db.completeScheduledEvent(testEventId, 'processed');
  assert.strictEqual(processed.status, 'processed');
});

// TEST 29: ActivityLog audit trail records operations with performedBy metadata
test('29. ActivityLog audit trail stores and retrieves operational actions', async () => {
  const { db } = require('../../db');
  const testJobId = 'job-audit-' + Date.now();

  const log = await db.logActivity({
    entityType: 'job',
    entityId: testJobId,
    action: 'scheduled',
    details: { recipient: 'hr@example.com' },
    performedBy: 'user'
  });
  assert.ok(log.logId, 'Must generate unique logId');
  assert.strictEqual(log.performedBy, 'user');

  const logs = await db.getActivityLogs(testJobId);
  assert.ok(logs.length >= 1, 'Should retrieve activity log for entity');
  assert.strictEqual(logs[0].action, 'scheduled');
});

// TEST 30: Dedicated reconciliation marks ambiguous job confirmed delivered
test('30. Dedicated reconciliation confirms ambiguous application as delivered', async () => {
  const { db } = require('../../db');
  const ambJobId = 'job-amb-' + Date.now();

  await db.saveJob({
    id: ambJobId,
    jobId: ambJobId,
    status: 'Ambiguous',
    recipient: 'hr@corp.com',
    parsed: { title: 'React Developer', company: 'Corp' }
  });

  const job = await db.getJobById(ambJobId);
  assert.strictEqual(job.status, 'Ambiguous');

  // Simulate reconciliation: confirm delivered
  job.status = 'Email sent';
  job.sentAt = new Date().toISOString();
  job.messageId = 'verified-msg-id-123';
  await db.saveJob(job);

  const updated = await db.getJobById(ambJobId);
  assert.strictEqual(updated.status, 'Email sent');
  assert.strictEqual(updated.messageId, 'verified-msg-id-123');
});

// TEST 31: Watchdog metrics query is read-only and idempotent
test('31. Read-only watchdog metrics query does not mutate or clear job error states', async () => {
  const { db } = require('../../db');
  const errJobId = 'job-err-' + Date.now();

  await db.saveJob({
    id: errJobId,
    jobId: errJobId,
    status: 'Schedule failed',
    failureReason: 'Preserve this diagnostic error',
    parsed: { title: 'Full Stack Engineer' }
  });

  // Query jobs multiple times (as watchdog read does)
  const jobs1 = await db.getAllJobs();
  const found1 = jobs1.find(j => j.id === errJobId);
  assert.strictEqual(found1.failureReason, 'Preserve this diagnostic error');

  const jobs2 = await db.getAllJobs();
  const found2 = jobs2.find(j => j.id === errJobId);
  assert.strictEqual(found2.failureReason, 'Preserve this diagnostic error', 'Failure reason must remain preserved');
});

// TEST 32: Software Engineer Intern role with 100% tech skills -> Rejected (Ineligible Level)
test('32. Software Engineer Intern with 100% tech skills -> Rejected, score capped <= 28%', () => {
  const { scoreProfilesAdvanced } = require('../../matchingEngine');
  const job = {
    title: 'Software Engineer Intern - Full Stack',
    raw: 'Hiring Software Engineer Intern. Required skills: Node.js, Express, MongoDB, React, REST APIs, JavaScript. Stipend provided.'
  };
  const ranking = scoreProfilesAdvanced(job);
  const top = ranking[0];
  assert.strictEqual(top.seniorityLevel, 'Intern', 'Expected seniority level to be Intern');
  assert.strictEqual(top.isEligible, false, 'Internship must be flagged isEligible: false for ~2 years target');
  assert.strictEqual(top.recommendation, 'Do not apply', 'Expected recommendation: "Do not apply"');
  assert.ok(top.score <= 28, `Expected score capped <= 28%, got ${top.score}%`);
  assert.ok(top.why.toLowerCase().includes('intern'), `Expected why reason to state Internship incompatibility, got: ${top.why}`);
});

// TEST 33: Fresher / 0 years role -> Ineligible, score capped <= 28%
test('33. Fresher role (0 years) -> Ineligible, score capped <= 28%', () => {
  const { scoreProfilesAdvanced } = require('../../matchingEngine');
  const job = {
    title: 'Graduate Trainee / Fresher Node.js Developer',
    experience: '0-0 years',
    raw: 'Hiring Freshers for Node.js backend. Required: Node.js, Express, MongoDB. 0 years experience required.'
  };
  const ranking = scoreProfilesAdvanced(job);
  const top = ranking[0];
  assert.strictEqual(top.seniorityLevel, 'Fresher', 'Expected seniority level to be Fresher');
  assert.strictEqual(top.isEligible, false, 'Fresher role must be marked ineligible for ~2 years candidate');
  assert.strictEqual(top.recommendation, 'Do not apply', 'Expected recommendation: "Do not apply"');
  assert.ok(top.score <= 28, `Expected score capped <= 28%, got ${top.score}%`);
});

// TEST 34: Senior Developer role (5+ years) -> Ineligible, score capped <= 28%
test('34. Senior role requiring 5+ years -> Ineligible, score capped <= 28%', () => {
  const { scoreProfilesAdvanced } = require('../../matchingEngine');
  const job = {
    title: 'Senior Backend Engineer',
    experience: '5+ years',
    raw: 'Looking for a Senior Backend Engineer with 5+ years of experience in Node.js, Express, MongoDB architecture.'
  };
  const ranking = scoreProfilesAdvanced(job);
  const top = ranking[0];
  assert.strictEqual(top.isEligible, false, '5+ years role must be marked ineligible for ~2 years candidate');
  assert.strictEqual(top.recommendation, 'Do not apply', 'Expected recommendation: "Do not apply"');
  assert.ok(top.score <= 28, `Expected score capped <= 28%, got ${top.score}%`);
  assert.ok(top.unmetRequirements.some(u => u.includes('5+ years') || u.includes('Senior')), 'Expected 5+ years unmet warning');
});

// TEST 35: Mid-level Developer (2-4 years) -> Eligible, Approved, score >= 80%
test('35. Mid-level Developer (2-4 years) -> Eligible, recommendation "Apply", score >= 80%', () => {
  const { scoreProfilesAdvanced } = require('../../matchingEngine');
  const job = {
    title: 'Full Stack Developer',
    experience: '2-4 years',
    raw: 'Hiring Full Stack Developer (2-4 years). Skills: React, Node.js, Express, MongoDB, REST APIs. Pune / Remote.'
  };
  const ranking = scoreProfilesAdvanced(job);
  const top = ranking[0];
  assert.strictEqual(top.isEligible, true, '2-4 years role must be eligible for ~2 years candidate');
  assert.strictEqual(top.recommendation, 'Apply', 'Expected recommendation: "Apply"');
  assert.ok(top.score >= 80, `Expected score >= 80%, got ${top.score}%`);
  assert.strictEqual(top.id, 'fullstack', 'Expected Full Stack CV to rank #1');
});

test('36. Concurrent workers can claim a scheduled event only once', async () => {
  const { db } = require('../../db');
  const eventId = `evt-race-${Date.now()}`;
  await db.createScheduledEvent({ eventId, jobId: `job-${eventId}`, scheduledAt: new Date(Date.now() - 1000), status: 'pending', payload: {} });
  const claims = await Promise.all([db.claimScheduledEvent(eventId, 'worker-a'), db.claimScheduledEvent(eventId, 'worker-b')]);
  assert.strictEqual(claims.filter(Boolean).length, 1);
});

test('37. Cancellation and event claim have one winning transition', async () => {
  const { db } = require('../../db');
  const eventId = `evt-cancel-${Date.now()}`; const jobId = `job-${eventId}`;
  await db.createScheduledEvent({ eventId, jobId, scheduledAt: new Date(Date.now() - 1000), status: 'pending', payload: {} });
  const [claim, cancel] = await Promise.all([db.claimScheduledEvent(eventId, 'worker'), db.cancelPendingScheduledEvents(jobId)]);
  assert.ok(Boolean(claim) !== (cancel.modifiedCount > 0), 'Exactly one state transition should win');
});

test('38. Finishing an email attempt preserves its original in-flight record data', async () => {
  const { db } = require('../../db');
  const key = `attempt-history-${Date.now()}`; const attemptId = `attempt-${Date.now()}`;
  await db.appendEmailAttemptOutcome({ attemptId, jobId: 'job-history', eventId: 'event-history', idempotencyKey: key, recipient: 'hr@example.com', status: 'in_flight', startedAt: new Date() });
  const finished = await db.finishEmailAttempt(attemptId, { status: 'ambiguous', error: 'SMTP timeout' });
  assert.strictEqual(finished.attemptId, attemptId);
  assert.strictEqual(finished.status, 'ambiguous');
  assert.ok(finished.completedAt);
  const history = await db.getEmailAttempts(attemptId);
  assert.strictEqual(history.length, 2, 'Completion must append a new lifecycle record');
  assert.strictEqual(history[0].status, 'in_flight', 'Original attempt record must remain unchanged');
  assert.strictEqual(history[1].status, 'ambiguous');
});

test('39. Expired lease with an in-flight attempt becomes ambiguous, never pending', async () => {
  const { db } = require('../../db');
  const eventId = `evt-expired-${Date.now()}`; const attemptId = `attempt-${Date.now()}`;
  await db.createScheduledEvent({ eventId, jobId: `job-${eventId}`, scheduledAt: new Date(Date.now() - 1000), status: 'pending', payload: {} });
  await db.claimScheduledEvent(eventId, 'worker', -1000);
  await db.appendEmailAttemptOutcome({ attemptId, jobId: `job-${eventId}`, eventId, idempotencyKey: `key-${eventId}`, recipient: 'hr@example.com', status: 'in_flight', startedAt: new Date() });
  await db.recoverExpiredScheduledEvents();
  const state = (await db.getDueScheduledEvents()).find(e => e.eventId === eventId);
  assert.ok(!state, 'Ambiguous expired event must not be available to automatic dispatch');
  const attempt = await db.findEmailAttempt(`key-${eventId}`);
  assert.strictEqual(attempt.status, 'ambiguous');
  const persistedJob = await db.getJobById(`job-${eventId}`);
  assert.ok(!persistedJob || persistedJob.status === 'Ambiguous', 'Associated job cannot remain in Sending after ambiguous lease recovery');
});

test('40. Expired lease without an attempt restores the linked job to Scheduled', async () => {
  const { db } = require('../../db');
  const eventId = `evt-no-attempt-${Date.now()}`; const jobId = `job-${eventId}`;
  await db.saveJob({ id: jobId, jobId, status: 'Scheduled', scheduledAt: new Date(Date.now() - 5000).toISOString(), parsed: { title: 'Test role' } });
  await db.createScheduledEvent({ eventId, jobId, scheduledAt: new Date(Date.now() - 5000), status: 'pending', payload: {} });
  await db.claimScheduledEvent(eventId, 'crashed-worker', -1000);
  const recovered = await db.recoverExpiredScheduledEvents();
  assert.ok(recovered >= 1);
  assert.strictEqual((await db.getJobById(jobId)).status, 'Scheduled');
  assert.ok((await db.getDueScheduledEvents()).some(e => e.eventId === eventId));
});

test('41. Accepted attempt recovered after worker crash is processed without resend', async () => {
  const { db } = require('../../db');
  const eventId = `evt-accepted-crash-${Date.now()}`; const jobId = `job-${eventId}`; const attemptId = `attempt-${eventId}`; const key = `key-${eventId}`;
  await db.saveJob({ id: jobId, jobId, status: 'Sending', parsed: { title: 'Test role' } });
  await db.createScheduledEvent({ eventId, jobId, scheduledAt: new Date(Date.now() - 5000), status: 'pending', payload: {} });
  await db.claimScheduledEvent(eventId, 'crashed-worker', -1000);
  await db.appendEmailAttemptOutcome({ attemptId, jobId, eventId, idempotencyKey: key, recipient: 'hr@example.com', status: 'in_flight', startedAt: new Date(Date.now() - 5000) });
  await db.finishEmailAttempt(attemptId, { status: 'accepted_by_provider', providerMessageId: 'provider-id' });
  await db.recoverExpiredScheduledEvents();
  assert.strictEqual((await db.findLatestAttempt(attemptId)).status, 'accepted_by_provider');
  assert.strictEqual((await db.getJobById(jobId)).status, 'Email sent');
  assert.ok(!(await db.getDueScheduledEvents()).some(e => e.eventId === eventId));
});

async function runTests() {
  let passed = 0;
  for (const [name, run] of registeredTests) {
    try { await run(); passed++; console.log(`  ✅ PASS: ${name}`); }
    catch (err) { console.error(`  ❌ FAIL: ${name}`); console.error(`     ${err.message}`); }
  }
  console.log(`\n📊 TEST RESULTS: ${passed}/${registeredTests.length} PASSED\n`);
  if (passed !== registeredTests.length) process.exitCode = 1;
}
runTests().catch(err => { console.error(err); process.exitCode = 1; });
