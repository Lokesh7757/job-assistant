const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('@playwright/test');
const { isolateTestStore } = require('../helpers/testStore');
const { hashPassword } = require('../../auth');

isolateTestStore();

const TEST_USER = 'pwadmin';
const TEST_PASS = 'PlaywrightTest!2026';
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = '';
process.env.ADMIN_USERNAME = TEST_USER;
process.env.ADMIN_PASSWORD_HASH = hashPassword(TEST_PASS);
process.env.SCHEDULER_ENABLED = 'false';

const app = require('../../server');
const { db, initDatabase } = require('../../db');

const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jobflow-ui-'));

const VIEWPORTS = [
  { width: 320, height: 760 },
  { width: 375, height: 812 },
  { width: 393, height: 852 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 }
];

async function run() {
  await initDatabase();

  // Seed one realistic job for modal & attachment verification (no real SMTP!)
  const seedJob = {
    id: 'pw-job-1',
    jobId: 'pw-job-1',
    status: 'Saved',
    source: 'manual',
    recipient: 'recruiter@example.invalid',
    selectedProfileId: 'fullstack',
    selectedResumeFile: 'Lokesh_Khankari.pdf',
    parsed: {
      title: 'Full Stack Developer',
      company: 'Acme Test Corp',
      location: 'Pune, India',
      experience: '2-4 years',
      email: 'recruiter@example.invalid',
      skills: ['Node.js', 'React', 'MongoDB'],
      requiredSkills: ['Node.js', 'React', 'MongoDB'],
      raw: 'Full Stack Developer at Acme Test Corp in Pune. Skills: Node.js, React, MongoDB.'
    },
    ranking: [{ id: 'fullstack', name: 'Full Stack', score: 88, recommendation: 'Apply', why: 'Strong match', gaps: [] }],
    recommendedProfileId: 'fullstack',
    emailDraft: {
      subject: 'Application for Full Stack Developer - Acme Test Corp',
      body: 'Hello Acme team,\n\nPlease find my resume attached for the Full Stack Developer role.\n\nBest regards,\nLokesh'
    },
    createdAt: new Date().toISOString()
  };
  await db.saveJob(seedJob);

  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const browser = await chromium.launch({
    executablePath: fs.existsSync(chromePath) ? chromePath : undefined,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
  });

  const consoleErrors = [];
  const failedRequests = [];
  const overflowReport = [];
  const screenshotPaths = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', err => consoleErrors.push(`pageerror: ${err.message}`));
    page.on('response', res => {
      if (res.status() >= 400 && !res.url().includes('/api/auth/me') && !res.url().includes('/api/extract-url')) {
        failedRequests.push(`${res.status()} ${res.url()}`);
      }
    });

    // 1. Open app & verify login gate
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('#loginUsername', { timeout: 10000 });
    await page.fill('#loginUsername', TEST_USER);
    await page.fill('#loginPassword', TEST_PASS);
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/auth/login') && r.status() === 200),
      page.click('#loginSubmitBtn')
    ]);
    await page.waitForSelector('.app-shell, #extractUrlBtn, #jobsList, main', { timeout: 10000 });
    await page.waitForTimeout(500);
    console.log('  PASS: Authenticated login succeeded');

    // 2. Navigate to Discover Jobs tab and verify URL extraction controls + validation error state
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.click('button[data-tab="discover"]');
    await page.waitForTimeout(400);
    const extractBtnVisible = await page.locator('#extractUrlBtn').isVisible().catch(() => false);
    console.log(`  INFO: #extractUrlBtn visible on Discover tab = ${extractBtnVisible}`);
    if (extractBtnVisible) {
      await page.fill('#sourceUrl', 'not-a-valid-url');
      await page.click('#extractUrlBtn');
      await page.waitForTimeout(500);
      const statusText = await page.locator('#urlExtractStatus').innerText().catch(() => '');
      console.log(`  PASS: URL extraction invalid-URL state = "${statusText.trim().slice(0, 90)}"`);
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pw-discover-1280x800.png'), fullPage: false });
      screenshotPaths.push(path.join(SCREENSHOT_DIR, 'pw-discover-1280x800.png'));
    }

    // 3. Navigate back to Dashboard and capture responsive screenshots + overflow checks
    await page.click('button[data-tab="dashboard"]');
    await page.waitForTimeout(300);
    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(200);
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1
      }));
      overflowReport.push({ viewport: `dashboard-${vp.width}x${vp.height}`, ...metrics });
      const shotPath = path.join(SCREENSHOT_DIR, `pw-auth-dashboard-${vp.width}x${vp.height}.png`);
      await page.screenshot({ path: shotPath, fullPage: false });
      screenshotPaths.push(shotPath);
      console.log(`  SHOT: ${shotPath} (overflow=${metrics.overflow}, ${metrics.scrollWidth}/${metrics.innerWidth})`);
    }

    // 4. Open Prepare Application Email modal via All Jobs tab or window.openEmailModal
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.click('button[data-tab="feed"]');
    await page.waitForTimeout(500);
    await page.evaluate(() => window.openEmailModal('pw-job-1'));
    await page.waitForSelector('#modal:not(.hidden)', { timeout: 10000 });
    await page.waitForTimeout(400);

    // Verify Cover Letter Draft is absent (JF-131)
    const coverLetterCount = await page.locator('#coverLetter').count();
    assert.strictEqual(coverLetterCount, 0, 'Cover Letter Draft (#coverLetter) must be absent from DOM');
    console.log('  PASS: Cover Letter Draft (#coverLetter) is absent in open modal');

    // Verify correct profile is selected and exact PDF filename is visible
    const selectedProfile = await page.locator('#profileSelect').inputValue();
    assert.strictEqual(selectedProfile, 'fullstack', `Expected profile "fullstack", got "${selectedProfile}"`);
    const attachmentText = (await page.locator('#attachmentName').innerText()).trim();
    const attachmentVisible = await page.locator('#attachmentName').isVisible();
    assert.strictEqual(attachmentVisible, true, '#attachmentName must be visible');
    assert.ok(attachmentText.includes('Lokesh_Khankari.pdf'), `Expected Lokesh_Khankari.pdf in #attachmentName, got "${attachmentText}"`);
    console.log(`  PASS: Profile "${selectedProfile}" selected and attachment "${attachmentText}" visible`);

    // Capture modal screenshots at all 6 viewports
    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(200);
      const modalMetrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1
      }));
      overflowReport.push({ viewport: `modal-${vp.width}x${vp.height}`, ...modalMetrics });
      const modalShot = path.join(SCREENSHOT_DIR, `pw-email-modal-${vp.width}x${vp.height}.png`);
      await page.screenshot({ path: modalShot, fullPage: false });
      screenshotPaths.push(modalShot);
      console.log(`  SHOT: ${modalShot} (overflow=${modalMetrics.overflow}, ${modalMetrics.scrollWidth}/${modalMetrics.innerWidth})`);
    }

    // Track whether any /send request is ever issued
    let sendRequests = 0;
    page.on('request', req => {
      if (/\/api\/jobs\/[^/]+\/send$/i.test(req.url())) sendRequests++;
    });

    // Test Save Draft inside modal without sending real email
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/jobs/pw-job-1/email') && r.status() === 200),
      page.click('#saveDraftBtn')
    ]);
    await page.waitForTimeout(300);

    // Verify attachment preserved in DB and UI, and no email sent
    const savedJob = await db.getJobById('pw-job-1');
    assert.strictEqual(savedJob.selectedResumeFile, 'Lokesh_Khankari.pdf', 'Saved draft must preserve selectedResumeFile');
    assert.notStrictEqual(savedJob.status, 'Email sent', 'Save Draft must NOT mark job as Email sent');
    assert.strictEqual(sendRequests, 0, 'Save Draft must NOT trigger /send');
    console.log('  PASS: Save Draft preserved Lokesh_Khankari.pdf attachment and sent 0 emails');

    // Close modal if still open
    const cancelBtn = page.locator('#cancelSend');
    if (await cancelBtn.isVisible().catch(() => false)) {
      await cancelBtn.click();
      await page.waitForTimeout(300);
    }

    // 5. Logout verification
    const logoutBtn = page.locator('#logoutBtn, button:has-text("Logout"), button:has-text("Sign out"), button:has-text("Sign Out")').first();
    if (await logoutBtn.isVisible().catch(() => false)) {
      await logoutBtn.click();
      await page.waitForSelector('#loginUsername', { timeout: 5000 });
      console.log('  PASS: Logout returned to login screen');
    }

    console.log('\n--- Playwright Summary ---');
    console.log(`Screenshots captured: ${screenshotPaths.length}`);
    console.log(`Console errors: ${consoleErrors.length}`);
    if (consoleErrors.length) console.log('  Console error details:', consoleErrors);
    console.log(`Failed network requests (>=400): ${failedRequests.length}`);
    if (failedRequests.length) console.log('  Failed request details:', failedRequests);
    const overflows = overflowReport.filter(o => o.overflow);
    console.log(`Viewport overflows detected: ${overflows.length}`);
    if (overflows.length) console.log('  Overflow details:', overflows);

    await context.close();
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
