const assert = require('assert');
const { reviewPdf, summarizeCvText } = require('../../pdfReview');

// Generate a small synthetic PDF so tests never read personal resumes.
function fixture(lines) {
  const escape = s => s.replace(/([\\()])/g, '\\$1');
  const stream = `BT /F1 12 Tf 50 750 Td ${lines.map((s, i) => `${i ? '0 -18 Td ' : ''}(${escape(s)}) Tj`).join('\n')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

async function run() {
  const review = await reviewPdf(fixture(['Skills', 'Node.js and MongoDB', 'Experience', '2 years of experience', 'Projects', 'Built a REST API', 'Contact', 'test@example.invalid']));
  assert.ok(review.skills.includes('Node.js') && review.skills.includes('MongoDB'));
  assert.ok(review.experienceLines.length && review.projectLines.length);
  assert.ok(review.emails.includes('test@example.invalid'));
  assert.strictEqual(review.requiresManualVerification, true);
  const blank = await reviewPdf(fixture([]));
  assert.ok(blank.warnings.some(w => w.includes('scanned')));
  assert.ok(summarizeCvText('unstructured text').warnings.length > 1);
  await assert.rejects(reviewPdf(Buffer.from('not a PDF')));
  console.log('PDF review tests: 4/4 passed (text, evidence, sparse/scanned, unreadable)');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
