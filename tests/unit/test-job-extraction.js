const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
require('../helpers/testStore').isolateTestStore();
process.env.MONGODB_URI = '';
const TEST_APP_KEY = 'test-job-extraction-key-1234567890';
process.env.APP_API_KEY = TEST_APP_KEY;
const app = require('../../server');
const { db, initDatabase } = require('../../db');
const { extractJobDetails, mergeJobDetails, isValidJobUrl } = require('../../jobDetails');
const { buildRoleSpecificEmail } = require('../../matchingEngine');

async function run() {
  let passed = 0;
  const check = async (name, fn) => { await fn(); passed++; console.log(`PASS: ${name}`); };
  const text = `Job title: Node.js Backend Developer\nCompany: Acme\nRecruiter: Alex Example\nLocation: Pune\nWork mode: Hybrid\nExperience: 2-4 years\nRequired skills: Node.js, MongoDB\nPreferred skills: AWS\nResponsibilities:\nBuild payment APIs\nEducation: Bachelor degree in Computer Science\nHow to apply: Email your CV to hr@example.invalid`;
  await check('Extract structured fields and skill groups', () => {
    const d = extractJobDetails(text);
    assert.strictEqual(d.title, 'Node.js Backend Developer'); assert.strictEqual(d.company, 'Acme');
    assert.strictEqual(d.workMode, 'Hybrid'); assert.strictEqual(d.recruiterName, 'Alex Example');
    assert.strictEqual(d.email, 'hr@example.invalid'); assert.ok(d.requiredSkills.includes('MongoDB'));
    assert.ok(d.preferredSkills.includes('AWS')); assert.ok(d.responsibilities.length && d.education.length && d.instructions.length);
  });
  await check('Missing fields and conflicting page information', () => {
    const empty = extractJobDetails('A posting with no details');
    assert.strictEqual(empty.company, ''); assert.strictEqual(empty.email, '');
    const merged = mergeJobDetails(extractJobDetails(text), extractJobDetails('Company: Other\nLocation: Mumbai'));
    assert.strictEqual(merged.details.company, 'Acme'); assert.ok(merged.conflicts.includes('company'));
  });
  await check('URL validation and LinkedIn normalization', () => {
    assert.ok(isValidJobUrl('https://www.linkedin.com/jobs/view/99887766?trk=feed'));
    assert.ok(!isValidJobUrl('not a URL'));
    assert.strictEqual(app.normalizeJobUrl('https://www.linkedin.com/jobs/view/99887766/?trk=feed#x'), 'https://linkedin.com/jobs/view/99887766');
  });
  await check('Unavailable and LinkedIn pages fall back to pasted text', async () => {
    const context = { URL, AbortSignal, fetch: async () => { throw new Error('Unavailable'); } };
    vm.createContext(context); vm.runInContext(fs.readFileSync('./public/jobSource.js', 'utf8'), context);
    assert.match((await context.readPublicJobPage('https://example.invalid/job')).status, /could not be read/);
    assert.match((await context.readPublicJobPage('https://linkedin.com/jobs/view/99887766')).status, /unavailable/);
  });
  await check('Public structured posting supplies missing details', async () => {
    const posting = { '@type': 'JobPosting', title: 'React Developer', hiringOrganization: { name: 'Example' },
      jobLocationType: 'TELECOMMUTE', description: 'Required skills: React and TypeScript' };
    class FixtureParser {
      parseFromString(value) {
        if (value === 'fixture page') return { querySelectorAll: () => [{ textContent: JSON.stringify(posting) }] };
        return { body: { querySelectorAll: () => [], textContent: String(value) } };
      }
    }
    const context = { URL, AbortSignal, DOMParser: FixtureParser, fetch: async url => ({ ok: true,
      text: async () => String(url).endsWith('/robots.txt') ? 'User-agent: *\nDisallow:' : 'fixture page' }) };
    vm.createContext(context); vm.runInContext(fs.readFileSync('./public/jobSource.js', 'utf8'), context);
    const source = await context.readPublicJobPage('https://example.invalid/jobs/1');
    assert.match(source.text, /Company: Example/);
    const merged = mergeJobDetails(extractJobDetails('Job title: React Developer'), extractJobDetails(source.text));
    assert.strictEqual(merged.details.company, 'Example'); assert.strictEqual(merged.details.workMode, 'Remote');
  });
  await check('Role templates use verified relevant skills only', () => {
    for (const title of ['Node.js Backend Developer', 'React.js Developer', 'Angular Developer', 'MERN Stack Developer', 'MEAN Stack Developer', 'Full Stack Developer']) {
      const draft = buildRoleSpecificEmail({ title, company: 'Acme', requiredSkills: ['React'], details: { recruiterName: 'Alex' } }, {},
        { verifiedAt: new Date(), name: 'Example', skills: ['React', 'Python'] });
      assert.ok(draft.subject.includes(title) && draft.subject.includes('Acme'));
      assert.ok(draft.body.includes('React') && !draft.body.includes('Python') && draft.body.includes('Dear Alex,'));
    }
    assert.ok(!buildRoleSpecificEmail({ title: 'Developer' }, {}, { skills: ['Python'] }).body.includes('Python'));
  });
  await check('Saved jobs preserve original URL and manual drafts on edit', async () => {
    await initDatabase();
    const url = 'https://www.linkedin.com/jobs/view/99887766?trk=feed';
    const job = await app.analyzeAndSave(text, 'manual', url, 'Company: Other');
    assert.strictEqual(job.originalSourceUrl, url); assert.strictEqual(job.parsed.company, 'Acme');
    const duplicate = await app.analyzeAndSave(text, 'manual', 'https://linkedin.com/jobs/view/99887766');
    assert.ok(duplicate.duplicate);
    const saved = await db.getJobById(job.id);
    saved.emailDraft = { subject: 'My subject', body: 'My edited body', coverLetter: 'My letter' }; await db.saveJob(saved);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/jobs/${job.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${TEST_APP_KEY}`
        },
        body: JSON.stringify({ location: 'Mumbai' })
      });
      assert.strictEqual(response.status, 200);
      assert.strictEqual((await response.json()).emailDraft.body, 'My edited body');
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
  await check('JF-128: Valid titles with MERN, React, Angular, and Node.js', () => {
    for (const title of [
      'MERN Stack Developer',
      'Senior React Developer',
      'Angular Frontend Engineer',
      'Node.js Backend Developer',
      'Full Stack Engineer (React / Node.js)'
    ]) {
      const d = extractJobDetails(`Job title: ${title}\nCompany: Acme\nLocation: Pune`);
      assert.strictEqual(d.title, title);
      assert.strictEqual(d.titleConfidence, 'high');
    }
  });
  await check('JF-128: Rejects description sentences, responsibility headings, and ellipsis snippets as titles', () => {
    const descOnly = `spans UI implementation, API design, database schema...\nResponsibilities:\nBuild APIs\nRequirements:\nNode.js, React`;
    const d1 = extractJobDetails(descOnly);
    assert.strictEqual(d1.title, '');
    assert.strictEqual(d1.titleConfidence, 'low');

    const badLabeled = `Role: spans UI implementation, API design, database schema...\nCompany: Acme`;
    const d2 = extractJobDetails(badLabeled);
    assert.strictEqual(d2.title, '');
    assert.strictEqual(d2.titleConfidence, 'low');

    for (const heading of ['Responsibilities:', 'Requirements:', 'Skills:', 'About the Role', 'Job Description:']) {
      const d = extractJobDetails(`${heading}\nBuild scalable software systems.\nReact, Node.js, MongoDB`);
      assert.strictEqual(d.title, '', `Expected heading "${heading}" not to be extracted as title`);
      assert.strictEqual(d.titleConfidence, 'low');
    }
  });
  await check('JF-128: Missing titles and overly long title-like paragraphs stay empty with low confidence', () => {
    const longLine = 'Senior Software Engineer responsible for architecting distributed microservices across multiple regions and collaborating with product managers every day';
    const d = extractJobDetails(longLine);
    assert.strictEqual(d.title, '');
    assert.strictEqual(d.titleConfidence, 'low');
  });
  await check('JF-128: Telegram messages with inconsistent formatting extract clean titles', () => {
    const tg = `🔥 We are hiring: React.js Developer at Acme Tech\n📍 Bengaluru (Hybrid)\n💼 2-4 years experience\n📧 hr@example.invalid`;
    const d = extractJobDetails(tg);
    assert.strictEqual(d.title, 'React.js Developer');
    assert.strictEqual(d.company, 'Acme Tech');
    assert.strictEqual(d.titleConfidence, 'high');
  });
  await check('JF-128: Manually edited titles are preserved across merges', () => {
    const merged = mergeJobDetails(
      { title: 'My Corrected Title', titleManuallyEdited: true },
      { title: 'Another Title', titleConfidence: 'high' }
    );
    assert.strictEqual(merged.details.title, 'My Corrected Title');
  });
  console.log(`Job extraction tests: ${passed}/${passed} passed`);
}
run().catch(err => { console.error(err); process.exitCode = 1; });
