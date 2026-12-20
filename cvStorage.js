const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB
const PROFILE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{1,62}$/;
const ALLOWED_MIME_TYPES = new Set(['application/pdf', 'application/x-pdf', '']);

function isValidProfileId(id) {
  return typeof id === 'string' && PROFILE_ID_REGEX.test(id);
}

function slugifyProfileId(name = '') {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const suffix = crypto.randomBytes(3).toString('hex');
  return base ? `custom-${base}-${suffix}` : `custom-${suffix}`;
}

function sanitizeDisplayFilename(rawName = 'resume.pdf') {
  const str = String(rawName || '').replace(/[\0-\x1f\x7f]/g, '');
  const base = path.basename(str.replace(/\\/g, '/')).trim();
  const cleaned = base
    .replace(/[^A-Za-z0-9._ -]/g, '_')
    .replace(/\.+/g, '.')
    .replace(/^[._ ]+/, '')
    .slice(0, 120);
  if (!cleaned) return 'resume.pdf';
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`;
}

function isPathInsideDir(baseDir, candidatePath) {
  if (!baseDir || !candidatePath) return false;
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(candidatePath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveSafeFileInDir(baseDir, filename) {
  if (!baseDir || typeof filename !== 'string' || !filename.trim()) return null;
  if (filename.includes('\0') || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    return null;
  }
  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, filename);
  if (!isPathInsideDir(resolvedBase, candidate)) return null;
  if (!fs.existsSync(candidate)) return null;
  try {
    const stat = fs.lstatSync(candidate);
    if (!stat.isFile()) return null;
    const realBase = fs.realpathSync(resolvedBase);
    const realTarget = fs.realpathSync(candidate);
    if (!isPathInsideDir(realBase, realTarget)) return null;
    return realTarget;
  } catch {
    return null;
  }
}

function validatePdfUpload({ fileName, mimeType = '', buffer } = {}) {
  if (!fileName || typeof fileName !== 'string') {
    return { valid: false, error: 'A PDF filename is required.' };
  }
  if (fileName.includes('\0')) {
    return { valid: false, error: 'Invalid filename.' };
  }
  const normalizedName = fileName.trim();
  if (!normalizedName.toLowerCase().endsWith('.pdf')) {
    return { valid: false, error: 'Only .pdf files are allowed.' };
  }
  const normalizedMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(normalizedMime)) {
    return { valid: false, error: 'Invalid file type. Expected application/pdf.' };
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { valid: false, error: 'Uploaded PDF file is empty.' };
  }
  if (buffer.length > MAX_PDF_BYTES) {
    return { valid: false, error: `PDF exceeds maximum allowed size of ${Math.round(MAX_PDF_BYTES / (1024 * 1024))} MB.` };
  }
  const header = buffer.subarray(0, 8).toString('latin1');
  if (!/^%PDF-\d\.\d/.test(header)) {
    return { valid: false, error: 'File content is not a valid PDF header.' };
  }
  const tailStart = Math.max(0, buffer.length - 1024);
  const tail = buffer.subarray(tailStart).toString('latin1');
  if (!tail.includes('%%EOF')) {
    return { valid: false, error: 'PDF appears incomplete or corrupted (missing EOF marker).' };
  }
  return {
    valid: true,
    displayName: sanitizeDisplayFilename(normalizedName),
    sizeBytes: buffer.length,
    checksum: crypto.createHash('sha256').update(buffer).digest('hex')
  };
}

function decodeBase64Pdf(dataBase64) {
  if (typeof dataBase64 !== 'string' || !dataBase64.trim()) return null;
  const cleaned = dataBase64.replace(/^data:application\/pdf(?:;[^,]*)?;base64,/i, '').trim();
  if (!cleaned || !/^[A-Za-z0-9+/=\s]+$/.test(cleaned)) return null;
  // Rough upper bound guard before allocating full buffer
  if (cleaned.length > Math.ceil(MAX_PDF_BYTES * 1.45)) {
    return Buffer.alloc(MAX_PDF_BYTES + 1);
  }
  return Buffer.from(cleaned, 'base64');
}

async function storePdfSafely(resumesDir, profileId, { fileName, mimeType, buffer }) {
  if (!isValidProfileId(profileId)) {
    throw new Error('Invalid CV profile identifier.');
  }
  const validation = validatePdfUpload({ fileName, mimeType, buffer });
  if (!validation.valid) {
    const err = new Error(validation.error);
    err.statusCode = 400;
    throw err;
  }

  await fs.promises.mkdir(resumesDir, { recursive: true });
  const uniqueSuffix = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  const storedFileName = `${profileId}-${uniqueSuffix}.pdf`;
  const finalPath = path.resolve(resumesDir, storedFileName);
  if (!isPathInsideDir(resumesDir, finalPath)) {
    throw new Error('Resolved storage path escaped resumes directory.');
  }

  const tempPath = path.resolve(resumesDir, `.tmp-${uniqueSuffix}-${crypto.randomBytes(4).toString('hex')}`);
  if (!isPathInsideDir(resumesDir, tempPath)) {
    throw new Error('Resolved temporary path escaped resumes directory.');
  }

  try {
    await fs.promises.writeFile(tempPath, buffer, { mode: 0o600, flag: 'wx' });
    await fs.promises.rename(tempPath, finalPath);
  } catch (err) {
    try { await fs.promises.unlink(tempPath); } catch {}
    throw err;
  }

  return {
    resumeFile: storedFileName,
    displayName: validation.displayName,
    sizeBytes: validation.sizeBytes,
    checksum: validation.checksum,
    uploadedAt: new Date()
  };
}

module.exports = {
  MAX_PDF_BYTES,
  isValidProfileId,
  slugifyProfileId,
  sanitizeDisplayFilename,
  isPathInsideDir,
  resolveSafeFileInDir,
  validatePdfUpload,
  decodeBase64Pdf,
  storePdfSafely
};
