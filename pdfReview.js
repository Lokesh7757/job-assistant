const { PDFParse } = require('pdf-parse');
const { extractCanonicalSkills } = require('./matchingEngine');

function summarizeCvText(text = '', pages = 0) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const projectLines = [];
  let inProjects = false;
  for (const line of lines) {
    if (/^(?:selected |personal |academic )?projects?\s*:?$/i.test(line)) { inProjects = true; continue; }
    if (/^(?:education|experience|work experience|employment|skills|certifications|contact)\s*:?$/i.test(line)) inProjects = false;
    if (inProjects && projectLines.length < 20) projectLines.push(line);
  }
  const emails = [...new Set(text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [])];
  const phones = [...new Set((text.match(/\+?\d[\d ()-]{8,}\d/g) || []).filter(s => s.replace(/\D/g, '').length >= 10))];
  const experienceLines = lines.filter(line => /\b(?:experience|years?\s+(?:of\s+)?(?:professional\s+)?experience|20\d\d\s*[-–]\s*(?:20\d\d|present))\b/i.test(line)).slice(0, 20);
  const warnings = ['Review all extracted details against the PDF. Layout and reading order may affect results.'];
  if (text.trim().length < 40) warnings.push('Little or no text was extracted. This PDF may be scanned or image-based. Review it manually.');
  const skills = extractCanonicalSkills(text);
  if (!skills.length) warnings.push('No recognized skills were found. Check the PDF manually.');
  if (!projectLines.length) warnings.push('A project section could not be identified reliably.');
  if (!experienceLines.length) warnings.push('Experience details could not be identified reliably.');
  if (!emails.length) warnings.push('No email address was identified.');
  return { pages, skills, experienceLines, projectLines, emails, phones, warnings, requiresManualVerification: true };
}

async function reviewPdf(buffer) {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const result = await parser.getText();
    return summarizeCvText(result.text || '', result.total || 0);
  } finally { await parser.destroy(); }
}

module.exports = { summarizeCvText, reviewPdf };
