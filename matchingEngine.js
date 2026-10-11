// Advanced Explainable CV Matching Engine
// Features: Weighted Skills, Canonical Aliases, Role Classification, Mandatory Requirement Checks

const CANONICAL_SKILLS = {
  'Node.js': {
    aliases: ['node.js', 'nodejs', 'node js', 'node'],
    regex: /\bnode(?:\.js|js|\s+js)?\b/i
  },
  'Express': {
    aliases: ['express', 'express.js', 'expressjs'],
    regex: /\bexpress(?:\.js|js)?\b/i
  },
  'MongoDB': {
    aliases: ['mongodb', 'mongo', 'mongoose'],
    regex: /\b(?:mongo(?:db)?|mongoose)\b/i
  },
  'React': {
    aliases: ['react', 'react.js', 'reactjs'],
    // Word boundary: must not match reactive, reactor, reaction
    regex: /\breact(?:\.js|js)?\b(?![a-zA-Z])/i
  },
  'Next.js': {
    aliases: ['next.js', 'nextjs'],
    regex: /\bnext(?:\.js|js)?\b/i
  },
  'Redux': {
    aliases: ['redux', 'redux toolkit', 'rtk'],
    regex: /\b(?:redux(?:\s*toolkit)?|rtk)\b/i
  },
  'Angular': {
    aliases: ['angular', 'angular.js', 'angularjs', 'angular signals'],
    regex: /\bangular(?:\.js|js|\s*\d+)?\b/i
  },
  'RxJS': {
    aliases: ['rxjs'],
    regex: /\brxjs\b/i
  },
  'PrimeNG': {
    aliases: ['primeng', 'prime ng'],
    regex: /\bprime\s*ng\b/i
  },
  'TypeScript': {
    aliases: ['typescript', 'ts'],
    regex: /\b(?:typescript|ts)\b/i
  },
  'JavaScript': {
    aliases: ['javascript', 'js', 'es6', 'ecmascript'],
    regex: /\b(?:javascript|es6\+?|ecmascript)\b/i
  },
  'REST APIs': {
    aliases: ['rest api', 'rest apis', 'restful api', 'restful apis', 'rest', 'api development'],
    regex: /\b(?:rest(?:ful)?\s*apis?|rest\s*api|api\s*development)\b/i
  },
  'AWS': {
    aliases: ['aws', 'amazon web services'],
    regex: /\b(?:aws|amazon\s*web\s*services)\b/i
  },
  'Docker': {
    aliases: ['docker', 'containerization'],
    regex: /\bdocker\b/i
  },
  'Kubernetes': {
    aliases: ['kubernetes', 'k8s'],
    regex: /\b(?:kubernetes|k8s)\b/i
  },
  'Redis': {
    aliases: ['redis'],
    regex: /\bredis\b/i
  },
  'GraphQL': {
    aliases: ['graphql'],
    regex: /\bgraphql\b/i
  },
  'PostgreSQL': {
    aliases: ['postgresql', 'postgres'],
    regex: /\bpostgres(?:ql)?\b/i
  },
  'MySQL': {
    aliases: ['mysql'],
    regex: /\bmysql\b/i
  },
  'Java': {
    aliases: ['java', 'spring', 'spring boot'],
    regex: /\b(?:java|spring(?:\s*boot)?)\b/i
  },
  'Python': {
    aliases: ['python', 'django', 'fastapi', 'flask'],
    regex: /\b(?:python|django|fastapi|flask)\b/i
  },
  'HTML': {
    aliases: ['html', 'html5'],
    regex: /\bhtml5?\b/i
  },
  'CSS': {
    aliases: ['css', 'css3', 'scss', 'sass', 'tailwind', 'bootstrap'],
    regex: /\b(?:css3?|scss|sass|tailwind(?:css)?|bootstrap)\b/i
  }
};

const PROFILES = [
  {
    id: 'nodejs',
    name: 'Node.js Developer',
    resumeFile: 'Lokesh_Khankari_Node_js_Developer.pdf',
    displayName: 'Lokesh_Khankari_Node_js_Developer.pdf',
    coreSkills: ['Node.js', 'Express', 'MongoDB', 'REST APIs', 'AWS', 'TypeScript', 'Redis', 'Docker', 'PostgreSQL', 'MySQL'],
    supportedRoles: ['backend', 'fullstack'],
    targetTitlesRegex: /\b(?:node|backend|back-end|api\s*developer|server-side)\b/i,
    legacyKeywords: ['node.js', 'nodejs', 'node js', 'express', 'express.js', 'mongodb', 'mongoose', 'backend', 'back-end', 'rest api', 'rest apis', 'aws', 'jwt', 'api development', 'api optimization']
  },
  {
    id: 'react',
    name: 'React Developer',
    resumeFile: 'Lokesh_Khankari_React_js_Developer.pdf',
    displayName: 'Lokesh_Khankari_React_js_Developer.pdf',
    coreSkills: ['React', 'Next.js', 'Redux', 'TypeScript', 'JavaScript', 'HTML', 'CSS', 'REST APIs'],
    supportedRoles: ['frontend_react', 'fullstack'],
    targetTitlesRegex: /\b(?:react|frontend|front-end|ui\s*developer|next\.?js)\b/i,
    legacyKeywords: ['react', 'react.js', 'reactjs', 'next.js', 'nextjs', 'react flow', 'redux', 'frontend', 'front-end', 'vite', 'typescript', 'ui development']
  },
  {
    id: 'angular',
    name: 'Angular Developer',
    resumeFile: 'Lokesh_Khankari_Angular_Developer.pdf',
    displayName: 'Lokesh_Khankari_Angular_Developer.pdf',
    coreSkills: ['Angular', 'RxJS', 'PrimeNG', 'TypeScript', 'JavaScript', 'HTML', 'CSS', 'REST APIs'],
    supportedRoles: ['frontend_angular', 'fullstack'],
    targetTitlesRegex: /\b(?:angular|frontend|front-end)\b/i,
    legacyKeywords: ['angular', 'rxjs', 'signals', 'angular signals', 'primeng', 'standalone components', 'route guards', 'lazy loading', 'typescript', 'angular services']
  },
  {
    id: 'fullstack',
    name: 'Full Stack Developer',
    resumeFile: 'Lokesh_Khankari.pdf',
    displayName: 'Lokesh_Khankari.pdf',
    coreSkills: ['Node.js', 'Express', 'MongoDB', 'React', 'Angular', 'TypeScript', 'REST APIs', 'AWS', 'JavaScript', 'HTML', 'CSS'],
    supportedRoles: ['fullstack', 'backend', 'frontend_react', 'frontend_angular'],
    targetTitlesRegex: /\b(?:full\s*stack|fullstack|mern|mean)\b/i,
    legacyKeywords: ['full stack', 'fullstack', 'mern', 'mean', 'react', 'angular', 'node.js', 'nodejs', 'express', 'mongodb', 'aws', 'rest api', 'typescript']
  }
];

// 1. Skill Extraction with Canonical Normalization & Boundary Checks
function extractCanonicalSkills(text = '') {
  const detected = new Set();
  const clean = String(text || '');

  for (const [canonicalName, def] of Object.entries(CANONICAL_SKILLS)) {
    if (def.regex.test(clean)) {
      detected.add(canonicalName);
    }
  }

  return Array.from(detected);
}

// 2. Separate Required vs Preferred Skills
function separateRequiredAndPreferredSkills(rawText = '', title = '') {
  const text = String(rawText || '');
  
  // Section regex patterns
  const preferredPatterns = /(?:preferred|nice\s*to\s*have|good\s*to\s*have|bonus|desired|plus|optional)\s*(?:skills|requirements|qualifications)?\s*[:\-–]?\s*([\s\S]*?)(?=(?:required|must\s*have|requirements|qualifications|benefits|we\s*offer|experience|location|$))/i;
  const requiredPatterns = /(?:required|must\s*have|mandatory|minimum|qualifications|core\s*tech|skills)\s*(?:skills|requirements)?\s*[:\-–]?\s*([\s\S]*?)(?=(?:preferred|nice\s*to\s*have|good\s*to\s*have|bonus|benefits|we\s*offer|salary|$))/i;

  const prefMatch = text.match(preferredPatterns);
  const reqMatch = text.match(requiredPatterns);

  let preferredSkills = [];
  let requiredSkills = [];

  if (prefMatch && prefMatch[1]) {
    preferredSkills = extractCanonicalSkills(prefMatch[1]);
  }

  if (reqMatch && reqMatch[1]) {
    requiredSkills = extractCanonicalSkills(reqMatch[1]);
  } else {
    // If no explicit "Required" heading, extract all skills from text
    const all = extractCanonicalSkills(text);
    // Exclude preferred from required
    requiredSkills = all.filter(s => !preferredSkills.includes(s));
  }

  // Remove any overlap: required always takes precedence
  preferredSkills = preferredSkills.filter(s => !requiredSkills.includes(s));

  // If both empty, fallback to scanning entire text
  if (requiredSkills.length === 0 && preferredSkills.length === 0) {
    requiredSkills = extractCanonicalSkills(text);
  }

  // Check if role title mentions a skill (e.g. "React Developer") -> must be in required
  const titleSkills = extractCanonicalSkills(title);
  titleSkills.forEach(ts => {
    if (!requiredSkills.includes(ts)) {
      requiredSkills.unshift(ts);
    }
    preferredSkills = preferredSkills.filter(s => s !== ts);
  });

  return {
    requiredSkills,
    preferredSkills,
    allSkills: [...new Set([...requiredSkills, ...preferredSkills])]
  };
}

// 3. Title & Role Classification
function classifyRole(title = '', fullText = '') {
  const text = `${title} ${fullText}`.toLowerCase();
  const lowerTitle = title.toLowerCase();

  // Check for unrelated roles first
  if (/\b(?:java(?!\s*script)|spring\s*boot|python|django|flask|golang|php|laravel|flutter|android|ios|swift|devops|sre|qa\s*engineer|data\s*scientist|machine\s*learning|c\+\+|dotnet|\.net|c#)\b/i.test(title)) {
    // If title specifically is for Java/Python/Devops etc.
    return {
      category: 'unrelated',
      label: 'Unrelated Technology Role',
      isUnrelated: true
    };
  }

  if (/\b(?:full\s*stack|fullstack|mern|mean)\b/i.test(lowerTitle)) {
    return { category: 'fullstack', label: 'Full Stack Developer', isUnrelated: false };
  }

  if (/\b(?:node|backend|back-end|api\s*developer)\b/i.test(lowerTitle)) {
    return { category: 'backend', label: 'Backend / Node.js Developer', isUnrelated: false };
  }

  if (/\b(?:angular)\b/i.test(lowerTitle)) {
    return { category: 'frontend_angular', label: 'Angular Developer', isUnrelated: false };
  }

  if (/\b(?:react|next\.?js|frontend|front-end|ui\s*developer)\b/i.test(lowerTitle)) {
    return { category: 'frontend_react', label: 'React / Frontend Developer', isUnrelated: false };
  }

  // Fallback to text signals
  if (/\b(mern|mean|full\s*stack)\b/i.test(text)) {
    return { category: 'fullstack', label: 'Full Stack Developer', isUnrelated: false };
  }
  if (/\b(node\.js|express|backend)\b/i.test(text) && !/\b(react|angular)\b/i.test(text)) {
    return { category: 'backend', label: 'Backend Developer', isUnrelated: false };
  }

  return { category: 'general_web', label: 'Web Developer', isUnrelated: false };
}

// 4. Mandatory Requirement & Experience Checks
function checkMandatoryRequirements(parsedJob) {
  const unmetRequirements = [];
  const text = `${parsedJob.experience || ''} ${parsedJob.raw || ''}`.toLowerCase();

  // Experience extraction
  let minYears = null;
  const expMatch = text.match(/(?:(\d+)(?:\s*[-–to]+\s*(\d+))?|\b(\d+)\+?)\s*(?:years?|yrs?)(?:\s*(?:of)?\s*experience)?/i);
  if (expMatch) {
    minYears = parseInt(expMatch[1] || expMatch[3], 10);
  }

  // Check against candidate experience ceiling (Profile calibrated for mid-level 2-5 yrs)
  if (minYears !== null && minYears >= 7) {
    unmetRequirements.push(`Experience Mismatch: Job requires ${minYears}+ years (Candidate profile is mid-level: 2–5 years)`);
  }

  // Work authorization / location check
  if (/\b(?:us\s*citizens?\s*only|security\s*clearance|active\s*secret|must\s*be\s*located\s*in\s*uk)\b/i.test(text)) {
    unmetRequirements.push('Specific work authorization / citizenship constraint detected');
  }

  return {
    minYears,
    unmetRequirements,
    isEligible: unmetRequirements.length === 0
  };
}

// 5. Main Scorer Function
function scoreProfilesAdvanced(job) {
  const { requiredSkills, preferredSkills, allSkills } = separateRequiredAndPreferredSkills(job.raw, job.title);
  const roleClassification = classifyRole(job.title, job.raw);
  const mandatoryCheck = checkMandatoryRequirements(job);

  const textLower = `${job.title} ${job.raw} ${allSkills.join(' ')}`.toLowerCase();

  return PROFILES.map(profile => {
    // A. Required Skills Alignment
    const matchedRequired = requiredSkills.filter(s => profile.coreSkills.includes(s));
    const missingRequired = requiredSkills.filter(s => !profile.coreSkills.includes(s));
    const reqScore = requiredSkills.length > 0
      ? (matchedRequired.length / requiredSkills.length) * 100
      : 80;

    // B. Preferred Skills Alignment
    const matchedPreferred = preferredSkills.filter(s => profile.coreSkills.includes(s));
    const missingPreferred = preferredSkills.filter(s => !profile.coreSkills.includes(s));
    const prefScore = preferredSkills.length > 0
      ? (matchedPreferred.length / preferredSkills.length) * 100
      : 100;

    // C. Role Classification Alignment
    let roleScore = 50;
    if (roleClassification.isUnrelated) {
      roleScore = 0;
    } else {
      switch (roleClassification.category) {
        case 'backend':
          roleScore = profile.id === 'nodejs' ? 100 : profile.id === 'fullstack' ? 70 : 15;
          break;
        case 'frontend_react':
          roleScore = profile.id === 'react' ? 100 : profile.id === 'fullstack' ? 70 : 15;
          break;
        case 'frontend_angular':
          roleScore = profile.id === 'angular' ? 100 : profile.id === 'fullstack' ? 65 : 15;
          break;
        case 'fullstack':
          roleScore = profile.id === 'fullstack' ? 100 : (profile.id === 'nodejs' || profile.id === 'react') ? 65 : 50;
          break;
        default:
          roleScore = 60;
      }
    }

    // Direct title bonus if title regex matches
    if (profile.targetTitlesRegex.test(job.title)) {
      roleScore = Math.min(100, roleScore + 15);
    }

    // D. Experience Alignment
    let expScore = 100;
    if (mandatoryCheck.minYears !== null) {
      if (mandatoryCheck.minYears >= 8) {
        expScore = 15; // Severe penalty for 8+ years (lead/principal)
      } else if (mandatoryCheck.minYears >= 6) {
        expScore = 50; // Partial penalty
      } else {
        expScore = 100; // Perfect for 1-5 years
      }
    }

    // E. Weighted Composite Calculation:
    // Required: 60%, Preferred: 20%, Role: 10%, Experience: 10%
    let weightedScore = 0;
    if (preferredSkills.length > 0) {
      weightedScore = (reqScore * 0.60) + (prefScore * 0.20) + (roleScore * 0.10) + (expScore * 0.10);
    } else {
      weightedScore = (reqScore * 0.70) + (roleScore * 0.15) + (expScore * 0.15);
    }

    // Penalties
    if (roleClassification.isUnrelated) {
      weightedScore = Math.min(22, weightedScore * 0.25);
    }
    if (mandatoryCheck.unmetRequirements.length > 0) {
      weightedScore = Math.min(65, weightedScore * 0.85);
    }

    const finalScore = Math.min(99, Math.max(5, Math.round(weightedScore)));

    // F. Legacy Keyword Score (kept for backwards compatibility)
    const legacyMatched = profile.legacyKeywords.filter(k => textLower.includes(k.toLowerCase()));
    let legacyScore = Math.round((legacyMatched.length / Math.max(profile.legacyKeywords.length * 0.36, 4)) * 100);
    if (profile.id === 'react' && /react developer|frontend|front-end/i.test(job.title)) legacyScore += 18;
    if (profile.id === 'nodejs' && /node|backend|back-end|api developer/i.test(job.title)) legacyScore += 18;
    if (profile.id === 'angular' && /angular/i.test(job.title)) legacyScore += 22;
    if (profile.id === 'fullstack' && /full.?stack|mern|mean/i.test(job.title)) legacyScore += 22;
    legacyScore = Math.min(99, legacyScore);

    // G. Explainable Summary Construction
    const expParts = [];
    if (requiredSkills.length > 0) {
      expParts.push(`${matchedRequired.length}/${requiredSkills.length} required skills`);
    }
    if (preferredSkills.length > 0) {
      expParts.push(`${matchedPreferred.length}/${preferredSkills.length} preferred`);
    }
    expParts.push(`${roleClassification.label}`);

    const explanation = expParts.join(' · ');

    return {
      id: profile.id,
      name: profile.name,
      resumeFile: profile.resumeFile,
      displayName: profile.displayName,
      score: finalScore,
      legacyScore,
      breakdown: {
        requiredSkills: {
          total: requiredSkills.length,
          matched: matchedRequired,
          missing: missingRequired
        },
        preferredSkills: {
          total: preferredSkills.length,
          matched: matchedPreferred,
          missing: missingPreferred
        },
        roleAlignmentScore: Math.round(roleScore),
        experienceAlignmentScore: Math.round(expScore)
      },
      unmetRequirements: mandatoryCheck.unmetRequirements,
      isEligible: mandatoryCheck.isEligible && !roleClassification.isUnrelated,
      roleClassification: roleClassification.category,
      explanation
    };
  }).sort((a, b) => b.score - a.score);
}

module.exports = {
  CANONICAL_SKILLS,
  PROFILES,
  extractCanonicalSkills,
  separateRequiredAndPreferredSkills,
  classifyRole,
  checkMandatoryRequirements,
  scoreProfilesAdvanced
};
