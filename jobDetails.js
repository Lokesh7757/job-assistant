const { extractCanonicalSkills, separateRequiredAndPreferredSkills } = require('./matchingEngine');

const headings = /^(?:job title|title|role|position|company|organization|organisation|location|work mode|experience|requirements|required skills|must have|preferred skills|nice to have|responsibilities|key responsibilities|qualifications|education|educational requirements|application instructions|how to apply|contact|recruiter|benefits|about (?:us|the company))\s*(?::|[-–]|$)/i;
const labels = {
  title: '(?:job title|title|position|role)', company: '(?:company(?: name)?|organization|organisation|client)',
  recruiterName: '(?:recruiter(?: name)?|contact person|hr name)', location: '(?:job location|work location|location)',
  experience: '(?:required experience|experience|experience required|exp)'
};
function labeled(text, label) {
  const match = text.match(new RegExp(`^[ \\t]*${label}[ \\t]*[:–-][ \\t]*([^\\n|•]+)`, 'im'));
  return match ? match[1].trim().slice(0, 180) : '';
}
function section(lines, heading) {
  const result = [];
  let active = false;
  for (const raw of lines) {
    const line = raw.replace(/^[\s•*–-]+/, '').trim();
    if (heading.test(line)) {
      active = true;
      const rest = line.replace(heading, '').replace(/^\s*[:–-]\s*/, '').trim();
      if (rest) result.push(rest);
    } else if (headings.test(line)) active = false;
    else if (active && line && result.length < 12) result.push(line);
  }
  return result.slice(0, 12);
}
function extractJobDetails(value = '') {
  const text = String(value).replace(/\r/g, '').slice(0, 80000);
  const cleanLines = text.replace(/^[^\p{L}\p{N}\n]+/gmu, '');
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
  const hiring = cleanLines.match(/(?:^|\n)[ \t]*(?:we(?:'re| are) hiring|urgent hiring|hiring|looking for|opening for|vacancy for)[ \t]*[:–-]?[ \t]*([^\n|•]+?)(?:[ \t]+at[ \t]+([^\n|•]+))?[ \t]*$/im);
  const titleLine = lines.find(s => s.length <= 100 && /\b(?:developer|engineer|architect|analyst|designer|manager|intern)\b/i.test(s) && !headings.test(s) && !/^(?:we|you|our|the|a|an)\b/i.test(s) && !/[.!?]$/.test(s));
  const title = labeled(cleanLines, labels.title) || hiring?.[1]?.trim() || titleLine || '';
  const company = labeled(cleanLines, labels.company) || text.match(/🏢\s*([^\n|•]+)/)?.[1]?.trim() || hiring?.[2]?.trim() || '';
  const email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || '';
  const experience = labeled(cleanLines, labels.experience) || text.match(/\b\d+(?:\s*[-–+]\s*\d*)?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:professional\s+)?experience\b/i)?.[0] || '';
  const location = labeled(cleanLines, labels.location) || text.match(/📍\s*([^\n|•]+)/)?.[1]?.trim() || '';
  const modeText = `${labeled(cleanLines, '(?:work mode|work arrangement|work type)')} ${location} ${(text.match(/\b(?:fully remote|remote (?:role|position|work)|work remotely|hybrid (?:role|position|work)|on[ -]?site (?:role|position|work)|in[ -]?office (?:role|position|work))\b/gi) || []).join(' ')}`;
  const workMode = /\bhybrid\b/i.test(modeText) ? 'Hybrid' : /\b(?:on[ -]?site|in[ -]?office)\b/i.test(modeText) ? 'On-site' : /\bremote\b/i.test(modeText) ? 'Remote' : '';
  const { requiredSkills, preferredSkills, allSkills } = separateRequiredAndPreferredSkills(text, title);
  const responsibilities = section(lines, /^(?:key |job |your )?responsibilities\b/i);
  const education = section(lines, /^(?:educational requirements|education|qualifications)\b/i).filter(s => /degree|bachelor|master|b\.?tech|m\.?tech|graduate|computer science|university/i.test(s));
  const instructions = section(lines, /^(?:application instructions|how to apply|apply)\b/i);
  const domains = ['payments', 'fintech', 'healthcare', 'e-commerce', 'ecommerce', 'finance', 'analytics', 'education', 'logistics', 'SaaS'];
  const domainKeywords = domains.filter(s => new RegExp(`\\b${s}\\b`, 'i').test(text));
  const groups = {
    languages: ['JavaScript', 'TypeScript', 'Java', 'Python', 'C#', 'Go'],
    frameworks: ['Node.js', 'Express', 'React', 'Next.js', 'Angular', 'RxJS', 'Redux', 'Spring Boot', 'Vue.js'],
    databases: ['MongoDB', 'PostgreSQL', 'MySQL', 'Redis', 'SQL'],
    cloud: ['AWS', 'Azure', 'GCP', 'Docker', 'Kubernetes', 'CI/CD']
  };
  const categories = Object.fromEntries(Object.entries(groups).map(([key, items]) => [key, allSkills.filter(s => items.some(i => i.toLowerCase() === s.toLowerCase()))]));
  return { title, company, recruiterName: labeled(cleanLines, labels.recruiterName), email, location, experience, workMode,
    requiredSkills, preferredSkills, skills: allSkills, responsibilities, education, instructions, domainKeywords, categories };
}
function mergeJobDetails(primary, secondary) {
  const merged = { ...primary };
  const conflicts = [];
  for (const key of ['title', 'company', 'recruiterName', 'email', 'location', 'experience', 'workMode', 'requiredSkills', 'preferredSkills', 'skills', 'responsibilities', 'education', 'instructions', 'domainKeywords']) {
    const a = primary[key], b = secondary?.[key];
    if ((!a || (Array.isArray(a) && !a.length)) && b && (!Array.isArray(b) || b.length)) merged[key] = b;
    else if (typeof a === 'string' && a && typeof b === 'string' && b && a.toLowerCase() !== b.toLowerCase()) conflicts.push(key);
    else if (['requiredSkills', 'preferredSkills'].includes(key) && Array.isArray(a) && a.length && Array.isArray(b) && b.length &&
      a.map(s => s.toLowerCase()).sort().join('|') !== b.map(s => s.toLowerCase()).sort().join('|')) conflicts.push(key);
  }
  if (!primary.skills?.length && secondary?.categories) merged.categories = secondary.categories;
  return { details: merged, conflicts };
}
function isValidJobUrl(value) {
  if (!value) return true;
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password; }
  catch { return false; }
}
module.exports = { extractJobDetails, mergeJobDetails, isValidJobUrl };
