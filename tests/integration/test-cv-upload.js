const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  MAX_PDF_BYTES,
  isValidProfileId,
  slugifyProfileId,
  sanitizeDisplayFilename,
  isPathInsideDir,
  resolveSafeFileInDir,
  validatePdfUpload,
  decodeBase64Pdf,
  storePdfSafely
} = require('../../cvStorage');

const VALID_PDF = Buffer.from('%PDF-1.4\n% Synthetic test fixture\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n', 'latin1');

async function run() {
  // 1. Profile ID validation
  assert.strictEqual(isValidProfileId('fullstack'), true);
  assert.strictEqual(isValidProfileId('custom-python-dev-a1b2c3'), true);
  assert.strictEqual(isValidProfileId('../etc/passwd'), false);
  assert.strictEqual(isValidProfileId('foo/bar'), false);
  assert.strictEqual(isValidProfileId('a'), false);
  assert.strictEqual(isValidProfileId('UPPERCASE'), false);

  const slug = slugifyProfileId('Python / ML Engineer!');
  assert.strictEqual(isValidProfileId(slug), true);
  assert.ok(slug.startsWith('custom-python-ml-engineer-'));

  // 2. Display filename sanitization
  assert.strictEqual(sanitizeDisplayFilename('../../evil/my resume?.pdf'), 'my resume_.pdf');
  assert.strictEqual(sanitizeDisplayFilename('resume'), 'resume.pdf');
  assert.strictEqual(sanitizeDisplayFilename('good\0name.pdf'), 'goodname.pdf');

  // 3. PDF upload validation
  const ok = validatePdfUpload({ fileName: 'resume.pdf', mimeType: 'application/pdf', buffer: VALID_PDF });
  assert.strictEqual(ok.valid, true);
  assert.strictEqual(ok.displayName, 'resume.pdf');
  assert.strictEqual(ok.sizeBytes, VALID_PDF.length);
  assert.strictEqual(typeof ok.checksum, 'string');
  assert.strictEqual(ok.checksum.length, 64);

  assert.strictEqual(validatePdfUpload({ fileName: 'resume.txt', mimeType: 'text/plain', buffer: VALID_PDF }).valid, false);
  assert.strictEqual(validatePdfUpload({ fileName: 'resume.pdf', mimeType: 'text/html', buffer: VALID_PDF }).valid, false);
  assert.strictEqual(validatePdfUpload({ fileName: 'resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('<script>alert(1)</script>') }).valid, false);
  assert.strictEqual(validatePdfUpload({ fileName: 'resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\ntruncated') }).valid, false);
  assert.strictEqual(validatePdfUpload({ fileName: 'resume.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(0) }).valid, false);
  assert.strictEqual(validatePdfUpload({ fileName: 'resume.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(MAX_PDF_BYTES + 1) }).valid, false);
  assert.strictEqual(validatePdfUpload({ fileName: 'bad\0.pdf', mimeType: 'application/pdf', buffer: VALID_PDF }).valid, false);

  // 4. Base64 decoding (raw and data URL)
  const decodedRaw = decodeBase64Pdf(VALID_PDF.toString('base64'));
  assert.ok(decodedRaw && decodedRaw.equals(VALID_PDF));
  const decodedDataUrl = decodeBase64Pdf(`data:application/pdf;base64,${VALID_PDF.toString('base64')}`);
  assert.ok(decodedDataUrl && decodedDataUrl.equals(VALID_PDF));
  assert.strictEqual(decodeBase64Pdf('not!valid@base64'), null);

  // 5. Path protection & safe immutable storage
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jobflow-cv-test-'));
  const resumesDir = path.join(tempRoot, 'resumes');
  const siblingDir = path.join(tempRoot, 'resumes-evil');
  fs.mkdirSync(resumesDir);
  fs.mkdirSync(siblingDir);
  const evilFile = path.join(siblingDir, 'secret.pdf');
  fs.writeFileSync(evilFile, VALID_PDF);

  try {
    // Prefix bypass check (/resumes-evil must NOT be treated as inside /resumes)
    assert.strictEqual(isPathInsideDir(resumesDir, evilFile), false);
    assert.strictEqual(isPathInsideDir(resumesDir, resumesDir), false);
    assert.strictEqual(resolveSafeFileInDir(resumesDir, '../resumes-evil/secret.pdf'), null);
    assert.strictEqual(resolveSafeFileInDir(resumesDir, '..\\resumes-evil\\secret.pdf'), null);
    assert.strictEqual(resolveSafeFileInDir(resumesDir, 'a/b.pdf'), null);
    assert.strictEqual(resolveSafeFileInDir(resumesDir, 'foo\0.pdf'), null);

    // Store two versions for the same profile -> old version remains intact (historical attachment handling)
    const v1 = await storePdfSafely(resumesDir, 'fullstack', {
      fileName: 'cv_v1.pdf',
      mimeType: 'application/pdf',
      buffer: VALID_PDF
    });
    const pdfV2 = Buffer.from('%PDF-1.4\n% Updated version 2\n%%EOF\n', 'latin1');
    const v2 = await storePdfSafely(resumesDir, 'fullstack', {
      fileName: 'cv_v2.pdf',
      mimeType: 'application/pdf',
      buffer: pdfV2
    });

    assert.notStrictEqual(v1.resumeFile, v2.resumeFile);
    assert.notStrictEqual(v1.checksum, v2.checksum);

    const v1Path = resolveSafeFileInDir(resumesDir, v1.resumeFile);
    const v2Path = resolveSafeFileInDir(resumesDir, v2.resumeFile);
    assert.ok(v1Path && fs.existsSync(v1Path));
    assert.ok(v2Path && fs.existsSync(v2Path));
    assert.strictEqual(fs.readFileSync(v1Path).equals(VALID_PDF), true);
    assert.strictEqual(fs.readFileSync(v2Path).equals(pdfV2), true);

    // Ensure no leftover temp files remain
    const storedFiles = fs.readdirSync(resumesDir);
    assert.strictEqual(storedFiles.some(f => f.startsWith('.tmp-')), false);

    console.log('CV upload security, path protection, and versioning checks passed');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
