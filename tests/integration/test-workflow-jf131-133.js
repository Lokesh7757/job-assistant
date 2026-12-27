const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');

require('../helpers/testStore').isolateTestStore();
process.env.MONGODB_URI = '';
process.env.NODE_ENV = 'test';

const app = require('../../server');
const { db, initDatabase } = require('../../db');
const { evaluateDuplicate, buildDescriptionFingerprint } = require('../../duplicateDetector');
const { extractJobFromUrl, validateSourceUrl, parseJobFromHtml } = require('../../urlExtractor');

function req(port, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const r = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers
      }
    }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let json = {};
        try { json = JSON.parse(data || '{}'); } catch {}
        resolve({ status: res.statusCode, body: json });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

async function run() {
  await initDatabase();
  const apiKey = 'jf-test-key-131-133';
  process.env.APP_API_KEY = apiKey;
  const auth = { Authorization: `Bearer ${apiKey}` };

  // ── JF-131: Cover Letter Removal & Legacy Compatibility ──
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'app.js'), 'utf8');
  assert.strictEqual(html.includes('id="coverLetter"'), false, 'Cover letter textarea must be removed');
  assert.strictEqual(html.includes('Cover Letter Draft'), false, 'Cover Letter Draft label must be removed');
  assert.strictEqual(appJs.includes('coverLetter'), false, 'app.js must not reference coverLetter');
  assert.ok(html.includes('id="emailSubject"') && html.includes('id="emailBody"'), 'Subject and body must remain');
  assert.ok(html.includes('id="attachmentName"') && html.includes('id="regenerateDraftBtn"'), 'Attachment & regenerate must remain');
  assert.ok(html.includes('id="extractUrlBtn"') && html.includes('id="urlPreviewCard"'), 'URL extract UI must exist');

  await db.saveJob({
    id: 'legacy-1',
    jobId: 'legacy-1',
    parsed: { title: 'Node.js Developer', company: 'Legacy Co', email: 'hr@legacy.example' },
    ranking: [{ id: 'nodejs', score: 85, breakdown: { requiredSkills: { matched: ['Node.js'] } } }],
    selectedProfileId: 'nodejs',
    selectedResumeFile: 'Lokesh_Khankari.pdf',
    recipient: 'hr@legacy.example',
    status: 'Saved',
    emailDraft: { subject: 'Old Subject', body: 'Old Body', coverLetter: 'Preserved legacy letter' }
  });

  const server = app.listen(0);
  const port = server.address().port;

  try {
    const gen = await req(port, 'POST', '/api/jobs/legacy-1/generate-email', auth, { profileId: 'nodejs' });
    assert.strictEqual(gen.status, 200);
    assert.ok(gen.body.subject && gen.body.body);
    assert.strictEqual('coverLetter' in gen.body, false, 'generate-email must not return coverLetter');

    const saved = await req(port, 'POST', '/api/jobs/legacy-1/email', auth, {
      profileId: 'nodejs', to: 'hr@legacy.example', subject: 'Updated Subject', body: 'Updated Body'
    });
    assert.strictEqual(saved.status, 200);
    const reloaded = await db.getJobById('legacy-1');
    assert.strictEqual(reloaded.emailDraft.subject, 'Updated Subject');
    assert.strictEqual(reloaded.emailDraft.coverLetter, 'Preserved legacy letter', 'Legacy coverLetter must remain intact');

    // ── JF-132: Opportunity-Based Duplicate Detection ──
    const baseDesc = 'Build REST APIs using Node.js, Express, MongoDB, Redis and Docker for our payments platform.';
    const existing = {
      id: 'node-1',
      status: 'Email sent',
      sentAt: new Date().toISOString(),
      recipient: 'careers@acme.example',
      parsed: { title: 'Node.js Developer', company: 'Acme Technologies', location: 'Bengaluru', email: 'careers@acme.example', raw: baseDesc },
      descriptionFingerprint: buildDescriptionFingerprint(baseDesc)
    };

    // Scenario A: Same company, same email, Node.js vs React -> allow both
    assert.strictEqual(evaluateDuplicate({
      id: 'r1',
      recipient: 'careers@acme.example',
      parsed: { title: 'React Developer', company: 'Acme Technologies', location: 'Bengaluru', raw: 'Build frontend dashboards using React and TypeScript.' }
    }, [existing]).classification, 'none', 'Scenario A failed');

    // Scenario B: Exact same company, role, location, description -> exact_duplicate
    assert.strictEqual(evaluateDuplicate({
      id: 'exact1',
      recipient: 'careers@acme.example',
      parsed: existing.parsed
    }, [existing]).classification, 'exact_duplicate', 'Scenario B failed');

    // Scenario C: Same company and role, different description -> possible_duplicate
    assert.strictEqual(evaluateDuplicate({
      id: 'n3',
      recipient: 'careers@acme.example',
      parsed: { title: 'Node.js Developer', company: 'Acme Technologies', location: 'Bengaluru', raw: 'Maintain internal GraphQL microservices, Kafka event streams, Kubernetes clusters, and billing jobs.' }
    }, [existing]).classification, 'possible_duplicate', 'Scenario C failed');

    // Scenario D: Different companies, same recruitment email -> allow both
    assert.strictEqual(evaluateDuplicate({
      id: 'b1',
      recipient: 'careers@acme.example',
      parsed: { title: 'Node.js Developer', company: 'Beta Systems', location: 'Bengaluru', raw: baseDesc }
    }, [existing]).classification, 'none', 'Scenario D failed');

    // Scenario E: Same company and role, different locations -> allow both
    assert.strictEqual(evaluateDuplicate({
      id: 'p1',
      recipient: 'careers@acme.example',
      parsed: { title: 'Node.js Developer', company: 'Acme Technologies', location: 'Pune', raw: baseDesc }
    }, [existing]).classification, 'none', 'Scenario E failed');

    await db.saveJob({ ...existing, jobId: existing.id });
    await db.saveJob({
      id: 'dup-exact', jobId: 'dup-exact', status: 'Saved',
      recipient: 'careers@acme.example', parsed: existing.parsed,
      emailDraft: { subject: 'S', body: 'B' }
    });
    await db.saveJob({
      id: 'dup-poss', jobId: 'dup-poss', status: 'Saved',
      recipient: 'careers@acme.example',
      parsed: { title: 'Node.js Developer', company: 'Acme Technologies', location: 'Bengaluru', raw: 'Maintain internal GraphQL microservices, Kafka event streams, Kubernetes clusters, and billing jobs.' },
      emailDraft: { subject: 'S', body: 'B' }
    });

    let sends = 0;
    app.setSmtpTransportForTests({
      sendMail: async () => {
        sends++;
        await new Promise(r => setTimeout(r, 60));
        return { messageId: `m-${sends}`, response: '250 OK' };
      }
    });

    const bExact = await req(port, 'POST', '/api/jobs/dup-exact/send', auth, {
      to: 'careers@acme.example', subject: 'S', body: 'B', profileId: 'nodejs'
    });
    assert.strictEqual(bExact.status, 409);
    assert.strictEqual(bExact.body.duplicateType, 'exact_duplicate');
    assert.strictEqual(sends, 0);

    const bPoss = await req(port, 'POST', '/api/jobs/dup-poss/send', auth, {
      to: 'careers@acme.example', subject: 'S', body: 'B', profileId: 'nodejs'
    });
    assert.strictEqual(bPoss.status, 409);
    assert.strictEqual(bPoss.body.duplicateType, 'possible_duplicate');
    assert.strictEqual(bPoss.body.requiresConfirmation, true);

    const [c1, c2] = await Promise.all([
      req(port, 'POST', '/api/jobs/dup-poss/send', auth, {
        to: 'careers@acme.example', subject: 'S', body: 'B', profileId: 'nodejs', confirmPossibleDuplicate: true
      }),
      req(port, 'POST', '/api/jobs/dup-poss/send', auth, {
        to: 'careers@acme.example', subject: 'S', body: 'B', profileId: 'nodejs', confirmPossibleDuplicate: true
      })
    ]);
    assert.deepStrictEqual([c1.status, c2.status].sort(), [200, 409]);
    assert.strictEqual(sends, 1);

    // ── JF-133: HTML Extraction & URL Validation ──
    const parsedJsonLd = parseJobFromHtml(`<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Node.js Developer',
      hiringOrganization: { name: 'Acme Corp' },
      jobLocation: { address: { addressLocality: 'Pune', addressCountry: 'India' } },
      jobLocationType: 'TELECOMMUTE',
      description: '<p>Build APIs with Node.js, Express, and MongoDB. Email hiring@acme.example.</p>'
    })}</script>`, 'linkedin_job');
    assert.strictEqual(parsedJsonLd.title, 'Node.js Developer');
    assert.strictEqual(parsedJsonLd.company, 'Acme Corp');
    assert.strictEqual(parsedJsonLd.workMode, 'Remote');
    assert.strictEqual(parsedJsonLd.email, 'hiring@acme.example');

    const parsedPost = parseJobFromHtml(
      '<meta property="og:title" content="Jane Doe posted on LinkedIn"><meta property="og:description" content="Job title: React Developer\nCompany: NovaTech\nEmail: jobs@novatech.example">',
      'linkedin_post'
    );
    assert.strictEqual(parsedPost.title, 'React Developer');
    assert.strictEqual(parsedPost.company, 'NovaTech');
    assert.strictEqual(parsedPost.email, 'jobs@novatech.example');

    assert.strictEqual((await extractJobFromUrl('not-a-url')).status, 'invalid_url');
    assert.strictEqual(validateSourceUrl('').valid, false);

    console.log('JF-131 / JF-132 / JF-133 workflow tests: ALL PASSED');
  } finally {
    app.resetSmtpTransport();
    server.close();
    delete process.env.APP_API_KEY;
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
