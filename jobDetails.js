const { extractCanonicalSkills, separateRequiredAndPreferredSkills } = require('./matchingEngine');

const headings = /^(?:job title|title|role|position|company|organization|organisation|location|work mode|experience|requirements|required skills|must have|preferred skills|nice to have|responsibilities|key responsibilities|qualifications|education|educational requirements|application instructions|how to apply|contact|recruiter|benefits|about (?:us|the company|the role|this role|the job|this position)|job description|role description|description|summary|overview|what you(?:'ll| will) do|who you are|skills|tech stack|technology stack|key skills)\s*(?::|[-–]|$)/i;

const TITLE_HEADING_ONLY = /^(?:job title|title|role|position|responsibilities|key responsibilities|requirements|required skills|preferred skills|nice to have|skills|key skills|tech stack|technology stack|qualifications|education|educational requirements|about (?:us|the company|the role|this role|the job|this position)|job description|role description|description|summary|overview|benefits|how to apply|application instructions|contact|recruiter|experience|location|work mode|company)\s*[:–-]?$/i;

const TITLE_ROLE_KEYWORD = /\b(?:developer|engineer|architect|analyst|designer|manager|intern|programmer|scientist|lead|specialist|consultant|administrator|sde|devops|qa|tester|full[\s-]?stack|front[\s-]?end|back[\s-]?end|mern|mean|software|web|mobile|android|ios|react|angular|node(?:\.?js)?|java|python|php|dotnet|\.net|golang)\b/i;

const DESCRIPTION_LEAD_RE = /^(?:we|you|our|your|this role|the role|this position|the position|this job|the ideal|candidate|must|should|will|responsible for|spans|involves|includes|requires|focuses|works|builds|designs|develops|collaborates|leads|manages|maintains|ensures|contributes|creates|implements|supports|experience (?:in|with|of)|knowledge of|proficiency in|strong|good|excellent|ability to|proven|hands[- ]on|looking for a|join our|about)\b/i;

const DESCRIPTION_PHRASE_RE = /\b(?:responsible for|spans\s+\w+|day[- ]to[- ]day|you will|you'll|we are looking|in this role|the ideal candidate|must have|nice to have|ability to|hands[- ]on experience|strong understanding|proficiency in|experience with|collaborate with|work closely|end[- ]to[- ]end)\b/i;

const labels = {
  title: '(?:job title|title|position|role)', company: '(?:company(?: name)?|organization|organisation|client)',
  recruiterName: '(?:recruiter(?: name)?|contact person|hr name)', location: '(?:job location|work location|location)',
  experience: '(?:required experience|experience|experience required|exp)'
};

function cleanCandidateTitle(raw = '') {
  return String(raw || '')
    .replace(/\r/g, '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/^(?:we(?:'re| are)\s+hiring|urgent\s+hiring|hiring\s+for|hiring|urgent\s+requirement|opening\s+for|vacancy\s+for|looking\s+for|job\s+title|title|position|role)\s*[:–\-|]?\s*/i, '')
    .replace(/^\s*[:–\-|•]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isValidJobTitle(candidate = '', { allowWithoutRoleKeyword = false } = {}) {
  const cleaned = cleanCandidateTitle(candidate);
  if (!cleaned || cleaned.length < 3 || cleaned.length > 90) return false;
  if (TITLE_HEADING_ONLY.test(cleaned) || headings.test(cleaned)) return false;

  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length > 12) return false;

  // Reject trailing ellipsis, sentence terminators, or commas
  if (/[.!?…,;]$/.test(cleaned) || /\.\.\./.test(cleaned)) return false;
  // Reject mid-sentence punctuation typical of paragraphs
  if (/;\s+/.test(cleaned) || /\.\s+[A-Z]/.test(cleaned)) return false;
  // Reject comma-separated skill lists or multi-clause descriptions (2+ commas)
  const commaCount = (cleaned.match(/,/g) || []).length;
  if (commaCount >= 2) return false;

  // Reject lines that start like lowercase sentence fragments (e.g. "spans UI implementation...")
  const rawTrimmed = String(candidate || '').trim();
  if (/^[a-z]/.test(rawTrimmed) && !/^(?:iOS|macOS|e[- ]?commerce|full[\s-]?stack|front[\s-]?end|back[\s-]?end|node\.?js|react\.?js|next\.?js|vue\.?js|angular|mern|mean|devops|qa|ui\/ux)\b/i.test(rawTrimmed)) {
    return false;
  }

  // Reject sentence-like description leads or phrases
  if (DESCRIPTION_LEAD_RE.test(cleaned)) return false;
  if (DESCRIPTION_PHRASE_RE.test(cleaned)) return false;

  // Reject URLs and email addresses as titles
  if (/https?:\/\/|@/i.test(cleaned)) return false;

  // Require at least one role/tech title keyword unless caller allows explicit structured labels
  if (!allowWithoutRoleKeyword && !TITLE_ROLE_KEYWORD.test(cleaned)) return false;

  // Reject pure skill list like "React, Node.js" with no role noun
  if (commaCount === 1 && !/\b(?:developer|engineer|architect|analyst|designer|manager|intern|programmer|scientist|lead|specialist|consultant|administrator|sde|devops|qa|tester)\b/i.test(cleaned)) {
    return false;
  }

  return true;
}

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

function extractJobTitleWithConfidence(cleanLines, lines) {
  // 1. Prefer explicit structured job-title labels ("Job title: ...", "Position: ...", "Role: ...")
  const labeledRaw = labeled(cleanLines, labels.title);
  if (labeledRaw) {
    const cleanedLabeled = cleanCandidateTitle(labeledRaw);
    if (isValidJobTitle(labeledRaw, { allowWithoutRoleKeyword: true })) {
      return { title: cleanedLabeled, titleConfidence: 'high' };
    }
  }

  // 2. Explicit hiring announcement lines ("We're hiring React Developer at Acme")
  const hiring = cleanLines.match(/(?:^|\n)[ \t]*(?:we(?:'re| are) hiring|urgent hiring|hiring|looking for|opening for|vacancy for)[ \t]*[:–-]?[ \t]*([^\n|•]+?)(?:[ \t]+at[ \t]+([^\n|•]+))?[ \t]*$/im);
  if (hiring?.[1]) {
    const candidate = cleanCandidateTitle(hiring[1]);
    if (isValidJobTitle(candidate)) {
      return { title: candidate, titleConfidence: 'high' };
    }
  }

  // 3. Early non-description title line (only scan top lines before body sections begin)
  for (const rawLine of lines.slice(0, 8)) {
    const stripped = rawLine.replace(/^[\s•*–-]+/, '').trim();
    if (headings.test(stripped) || TITLE_HEADING_ONLY.test(stripped)) {
      // Stop scanning into description/responsibilities/requirements sections
      if (/^(?:responsibilities|key responsibilities|requirements|required skills|skills|about|job description|description|summary|overview|qualifications|what you)/i.test(stripped)) {
        break;
      }
      continue;
    }
    const candidate = cleanCandidateTitle(stripped);
    if (isValidJobTitle(stripped) && candidate) {
      return { title: candidate, titleConfidence: 'medium' };
    }
  }

  // 4. Never fall back to a description snippet
  return { title: '', titleConfidence: 'low' };
}

function extractJobDetails(value = '') {
  const text = String(value).replace(/\r/g, '').slice(0, 80000);
  const cleanLines = text.replace(/^[^\p{L}\p{N}\n]+/gmu, '');
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
  const hiring = cleanLines.match(/(?:^|\n)[ \t]*(?:we(?:'re| are) hiring|urgent hiring|hiring|looking for|opening for|vacancy for)[ \t]*[:–-]?[ \t]*([^\n|•]+?)(?:[ \t]+at[ \t]+([^\n|•]+))?[ \t]*$/im);
  const { title, titleConfidence } = extractJobTitleWithConfidence(cleanLines, lines);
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
  return {
    title,
    titleConfidence,
    company,
    recruiterName: labeled(cleanLines, labels.recruiterName),
    email,
    location,
    experience,
    workMode,
    requiredSkills,
    preferredSkills,
    skills: allSkills,
    responsibilities,
    education,
    instructions,
    domainKeywords,
    categories
  };
}

function mergeJobDetails(primary, secondary) {
  const merged = { ...primary };
  const conflicts = [];
  for (const key of ['title', 'company', 'recruiterName', 'email', 'location', 'experience', 'workMode', 'requiredSkills', 'preferredSkills', 'skills', 'responsibilities', 'education', 'instructions', 'domainKeywords']) {
    if (key === 'title' && primary.titleManuallyEdited) continue;
    const a = primary[key], b = secondary?.[key];
    if ((!a || (Array.isArray(a) && !a.length)) && b && (!Array.isArray(b) || b.length)) {
      merged[key] = b;
      if (key === 'title' && secondary?.titleConfidence) merged.titleConfidence = secondary.titleConfidence;
    } else if (typeof a === 'string' && a && typeof b === 'string' && b && a.toLowerCase() !== b.toLowerCase()) conflicts.push(key);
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

module.exports = {
  extractJobDetails,
  mergeJobDetails,
  isValidJobUrl,
  isValidJobTitle,
  cleanCandidateTitle
};
