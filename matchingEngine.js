// Advanced Explainable Profile-Based Matching Engine for JobFlow
// Implements calibrated skill weighting, role/technology classification, experience calibration, and location fit

const CANONICAL_SKILLS = {
  'Node.js': {
    aliases: ['node.js', 'nodejs', 'node js', 'node'],
    regex: /\b(?:node(?:\.?js)?)\b/i
  },
  'React': {
    aliases: ['react', 'react.js', 'reactjs'],
    // Word boundary check ensures 'react' doesn't match 'reactive', 'reactor', or 'react native'
    regex: /\b(?:react(?:\.?js)?)(?!\s*native)\b/i
  },
  'React Native': {
    aliases: ['react native', 'react-native', 'reactnative'],
    regex: /\b(?:react\s*-?\s*native)\b/i
  },
  'Angular': {
    aliases: ['angular', 'angular.js', 'angularjs', 'angular 2+', 'angular 14+'],
    regex: /\bangular(?:js|\.js)?\b/i
  },
  'TypeScript': {
    aliases: ['typescript', 'ts'],
    regex: /\b(?:typescript|ts)\b/i
  },
  'JavaScript': {
    aliases: ['javascript', 'js', 'es6', 'es6+'],
    regex: /\b(?:javascript|es6\+?|(?<![.\w])js)\b/i
  },
  'Express': {
    aliases: ['express', 'express.js', 'expressjs'],
    regex: /\bexpress(?:\.?js)?\b/i
  },
  'MongoDB': {
    aliases: ['mongodb', 'mongo', 'mongoose'],
    regex: /\b(?:mongodb|mongo|mongoose)\b/i
  },
  'Next.js': {
    aliases: ['next.js', 'nextjs', 'next'],
    regex: /\bnext(?:\.?js)?\b/i
  },
  'Redux': {
    aliases: ['redux', 'redux toolkit', 'rtk'],
    regex: /\b(?:redux(?:\s*toolkit)?|rtk)\b/i
  },
  'RxJS': {
    aliases: ['rxjs'],
    regex: /\brxjs\b/i
  },
  'PrimeNG': {
    aliases: ['primeng'],
    regex: /\bprimeng\b/i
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
  'Python': {
    aliases: ['python', 'django', 'fastapi', 'flask'],
    regex: /\b(?:python|django|fastapi|flask)\b/i
  },
  'Java': {
    aliases: ['java', 'spring', 'spring boot'],
    regex: /\b(?:java|spring(?:\s*boot)?)\b/i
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

const DEFAULT_USER_PREFERENCES = {
  targetExperienceYears: 2,
  minExperienceAcceptable: 1,
  maxExperienceTarget: 3.5,
  preferredLocations: ['pune', 'remote', 'bengaluru', 'bangalore', 'mumbai', 'hyderabad'],
  workModes: ['remote', 'hybrid', 'on-site']
};

const PROFILES = [
  {
    id: 'nodejs',
    name: 'Node.js Developer',
    resumeFile: 'Lokesh_Khankari_Node_js_Developer.pdf',
    displayName: 'Lokesh_Khankari_Node_js_Developer.pdf',
    coreSkills: ['Node.js', 'Express', 'MongoDB', 'REST APIs', 'AWS', 'TypeScript', 'JavaScript', 'Redis', 'Docker', 'PostgreSQL', 'MySQL'],
    supportedRoles: ['backend', 'fullstack'],
    targetTitlesRegex: /\b(?:node(?:\.?js)?|backend|back-end|api\s*developer|server-side)\b/i,
    legacyKeywords: ['node.js', 'nodejs', 'node js', 'express', 'express.js', 'mongodb', 'mongoose', 'backend', 'back-end', 'rest api', 'rest apis', 'aws', 'jwt', 'api development']
  },
  {
    id: 'react',
    name: 'React Developer',
    resumeFile: 'Lokesh_Khankari_React_js_Developer.pdf',
    displayName: 'Lokesh_Khankari_React_js_Developer.pdf',
    coreSkills: ['React', 'Next.js', 'Redux', 'TypeScript', 'JavaScript', 'HTML', 'CSS', 'REST APIs'],
    supportedRoles: ['frontend_react', 'fullstack'],
    targetTitlesRegex: /\b(?:react(?!\s*native)|frontend|front-end|ui\s*developer|next\.?js)\b/i,
    legacyKeywords: ['react', 'react.js', 'reactjs', 'next.js', 'nextjs', 'redux', 'frontend', 'front-end', 'vite', 'typescript', 'ui development']
  },
  {
    id: 'angular',
    name: 'Angular Developer',
    resumeFile: 'Lokesh_Khankari_Angular_Developer.pdf',
    displayName: 'Lokesh_Khankari_Angular_Developer.pdf',
    coreSkills: ['Angular', 'RxJS', 'PrimeNG', 'TypeScript', 'JavaScript', 'HTML', 'CSS', 'REST APIs'],
    supportedRoles: ['frontend_angular', 'fullstack'],
    targetTitlesRegex: /\b(?:angular|frontend|front-end)\b/i,
    legacyKeywords: ['angular', 'rxjs', 'signals', 'primeng', 'standalone components', 'route guards', 'typescript']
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

// 1. Skill Extraction with Canonical Normalization & Word Boundaries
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
  const lines = text.split('\n');
  
  let inRequired = false;
  let inPreferred = false;
  const requiredLines = [];
  const preferredLines = [];
  const generalLines = [];

  const reqHeaderRegex = /^(?:required|mandatory|must\s*have|requirements|essential|core\s*skills|minimum\s*requirements?)\s*[:\-–]?/i;
  const prefHeaderRegex = /^(?:preferred|nice\s*to\s*have|good\s*to\s*have|bonus|plus|optional|desired)\s*[:\-–]?/i;

  for (const line of lines) {
    const trimmed = line.trim().replace(/^[•*–-]+\s*/, '');
    if (!trimmed) continue;

    if (prefHeaderRegex.test(trimmed)) {
      inPreferred = true;
      inRequired = false;
      preferredLines.push(trimmed);
    } else if (reqHeaderRegex.test(trimmed)) {
      inRequired = true;
      inPreferred = false;
      requiredLines.push(trimmed);
    } else if (/^(?:responsibilities|key responsibilities|education|qualifications|location|experience|how to apply|application instructions|benefits|about us)\s*[:–-]?/i.test(trimmed)) {
      inPreferred = false;
      inRequired = false;
      generalLines.push(trimmed);
    } else if (inPreferred) {
      preferredLines.push(trimmed);
    } else if (inRequired) {
      requiredLines.push(trimmed);
    } else {
      generalLines.push(trimmed);
    }
  }

  const requiredSkills = extractCanonicalSkills(requiredLines.join('\n'));
  const preferredSkills = extractCanonicalSkills(preferredLines.join('\n'));
  const allSkills = extractCanonicalSkills(text);

  let finalRequired = requiredSkills;
  let finalAll = allSkills;

  // If no explicit required section was split, all skills outside preferred are considered required
  if (finalRequired.length === 0) {
    const generalSkills = extractCanonicalSkills(generalLines.join('\n') + '\n' + title);
    const nonPreferred = generalSkills.filter(s => !preferredSkills.includes(s));
    finalRequired = nonPreferred.length > 0 ? nonPreferred : finalAll;
  }

  const combinedSearchText = `${title}\n${text}`;

  // For MERN roles, compare the Full Stack CV against MongoDB, Express.js, React.js, and Node.js requirements
  if (/\bmern\b/i.test(combinedSearchText)) {
    const mernMandatory = ['MongoDB', 'Express', 'React', 'Node.js'];
    mernMandatory.forEach(s => {
      if (!finalRequired.includes(s)) finalRequired.push(s);
      if (!finalAll.includes(s)) finalAll.push(s);
    });
  }

  // For MEAN roles, compare the Full Stack CV against MongoDB, Express.js, Angular, and Node.js requirements
  if (/\bmean\b/i.test(combinedSearchText)) {
    const meanMandatory = ['MongoDB', 'Express', 'Angular', 'Node.js'];
    meanMandatory.forEach(s => {
      if (!finalRequired.includes(s)) finalRequired.push(s);
      if (!finalAll.includes(s)) finalAll.push(s);
    });
  }

  return {
    requiredSkills: finalRequired,
    preferredSkills,
    allSkills: finalAll
  };
}

// 3. Strict Title and Role Classification
function classifyRole(title = '', rawText = '') {
  const full = `${title} \n ${rawText}`.toLowerCase();
  const titleLower = title.toLowerCase();

  // A. Check for Mobile / React Native (MUST NOT be treated as React Web!)
  if (/\b(?:react\s*-?\s*native|mobile\s*app|ios|android|flutter|swift|kotlin)\b/i.test(titleLower) ||
      (/\b(?:react\s*-?\s*native)\b/i.test(full) && !/\b(?:react(?:\.?js)?\s*(?:web|frontend))\b/i.test(full))) {
    return {
      category: 'mobile_react_native',
      label: 'React Native / Mobile Developer',
      isUnrelated: true,
      isUnsupportedTech: true,
      reason: 'Role targets mobile development (React Native/Mobile). Your profiles specialize in Web Development.'
    };
  }

  // B. Check for Python Developer (Different technology!)
  if (/\b(?:python|django|fastapi|flask|data\s*engineer|data\s*scientist|machine\s*learning|ai\s*engineer)\b/i.test(titleLower) ||
      (/^\s*(?:hiring|looking for|role)\s*[:\-–]?\s*.*python/i.test(full) && !/\b(?:node|mern|full\s*stack|react|angular)\b/i.test(titleLower))) {
    return {
      category: 'python_dev',
      label: 'Python Developer',
      isUnrelated: true,
      isUnsupportedTech: true,
      reason: 'Role is primarily for Python stack. Your CVs do not specialize in Python.'
    };
  }

  // C. Check for Java Developer
  if (/\b(?:java(?!\s*script)|spring\s*boot|hibernate|j2ee)\b/i.test(titleLower)) {
    return {
      category: 'java_dev',
      label: 'Java Developer',
      isUnrelated: true,
      isUnsupportedTech: true,
      reason: 'Role targets Java/Spring stack.'
    };
  }

  // D. Full Stack / MERN / MEAN
  if (/\b(?:full\s*stack|fullstack|mern|mean)\b/i.test(titleLower) ||
      (/\b(?:node(?:\.?js)?)\b/i.test(titleLower) && /\b(?:react|angular)\b/i.test(titleLower))) {
    return {
      category: 'fullstack',
      label: 'Full Stack Developer',
      isUnrelated: false,
      isUnsupportedTech: false
    };
  }

  // E. Frontend React Web
  if (/\b(?:react(?:\.?js)?|next\.?js)\b/i.test(titleLower) && !/\b(?:react\s*-?\s*native)\b/i.test(titleLower)) {
    return {
      category: 'frontend_react',
      label: 'React Developer (Web)',
      isUnrelated: false,
      isUnsupportedTech: false
    };
  }

  // F. Frontend Angular Web
  if (/\b(?:angular)\b/i.test(titleLower)) {
    return {
      category: 'frontend_angular',
      label: 'Angular Developer (Web)',
      isUnrelated: false,
      isUnsupportedTech: false
    };
  }

  // G. Backend Node.js
  if (/\b(?:node(?:\.?js)?|backend|back-end|api\s*developer|server-side)\b/i.test(titleLower)) {
    return {
      category: 'backend',
      label: 'Node.js Backend Developer',
      isUnrelated: false,
      isUnsupportedTech: false
    };
  }

  // H. General Web / Frontend
  if (/\b(?:frontend|front-end|web\s*developer|ui\s*developer|javascript\s*developer)\b/i.test(titleLower)) {
    return {
      category: 'general_web',
      label: 'Web / Frontend Developer',
      isUnrelated: false,
      isUnsupportedTech: false
    };
  }

  // I. Unrelated Roles (DevOps, QA, PHP, C++, .NET, Salesforce, Sales, etc.)
  if (/\b(?:devops|qa|sdet|test\s*engineer|php|laravel|c\+\+|\.net|c#|salesforce|ruby|golang|go\s*developer)\b/i.test(titleLower)) {
    return {
      category: 'unrelated',
      label: 'Unrelated Technology Role',
      isUnrelated: true,
      isUnsupportedTech: true,
      reason: 'Role technology stack does not align with your Web/Node/React/Angular CVs.'
    };
  }

  return {
    category: 'general_web',
    label: 'Software Developer',
    isUnrelated: false,
    isUnsupportedTech: false
  };
}

// 3b. Role Seniority & Career-Level Classifier
function detectSeniorityLevel(title = '', rawText = '') {
  const t = String(title || '').toLowerCase();
  const text = `${t} \n ${String(rawText || '').toLowerCase()}`;

  // 1. Intern / Internship (MUST be rejected for ~2 years professional developer)
  if (/\b(?:intern|internship|apprentice|apprenticeship)\b/i.test(t)) {
    return {
      level: 'Intern',
      isCompatible: false,
      reason: 'Role is an Internship. Incompatible with target ~2 years full-time professional experience.'
    };
  }

  // 2. Fresher / 0 years / College Graduate / Trainee
  if (/\b(?:fresher|0\s*years?|trainee|college\s*grad(?:uate)?|campus\s*(?:drive|hiring|recruitment)|graduate\s*trainee)\b/i.test(t) ||
      (/\b(?:freshers?\s+only|only\s+freshers?|freshers?\s+can\s+apply|0\s*to\s*0\s*years?)\b/i.test(rawText))) {
    return {
      level: 'Fresher',
      isCompatible: false,
      reason: 'Role is for Freshers / 0 years. Target profile has ~2 years professional experience.'
    };
  }

  // 3. Senior / Lead / Principal / Architect / Staff
  if (/\b(?:senior|sr\.?|lead|principal|architect|staff|director|head\s*of)\b/i.test(t)) {
    return {
      level: 'Senior',
      isCompatible: false,
      reason: 'Senior/Lead role requiring 5+ years experience or senior technical leadership.'
    };
  }

  // 4. Junior
  if (/\b(?:graduate|grad|entry[- ]level)\b/i.test(t)) return { level: 'Graduate', isCompatible: false, reason: 'Graduate entry roles are intended for candidates starting their professional careers.' };
  if (/\b(?:junior|jr\.?|associate)\b/i.test(t)) {
    return {
      level: 'Junior',
      isCompatible: true,
      reason: 'Junior/Associate developer level (aligns with 1-2 years experience).'
    };
  }

  if (/\b(?:senior|sr\.?|lead|principal|architect|staff|director|head\s*of)\b/i.test(t)) {
    return { level: 'Senior', isCompatible: false, reason: 'Senior, lead, or architect role exceeds the target experience level.' };
  }
  return {
    level: 'Mid-level',
    isCompatible: true,
    reason: 'Standard developer role (~2 years target fit).'
  };
}

// 4. Experience Fit & Calibration (Target ~2 Years)
function calibrateExperienceFit(jobExpStr = '', rawText = '', titleOrPrefs = '', maybePrefs = null) {
  const title = typeof titleOrPrefs === 'string' ? titleOrPrefs : '';
  const prefs = (typeof titleOrPrefs === 'object' && titleOrPrefs !== null)
    ? { ...DEFAULT_USER_PREFERENCES, ...titleOrPrefs }
    : (maybePrefs ? { ...DEFAULT_USER_PREFERENCES, ...maybePrefs } : DEFAULT_USER_PREFERENCES);

  const text = `${title} ${jobExpStr} ${rawText}`;
  const target = prefs.targetExperienceYears || 2;
  const warnings = [];

  // A. Check Seniority / Career Level first
  const seniority = detectSeniorityLevel(title, text);
  if (seniority.level === 'Intern') {
    warnings.push('Role level mismatch: Internship role is incompatible with ~2 years professional experience.');
    return {
      score: 0,
      status: 'Internship (Ineligible - target ~2 yrs)',
      level: 'Intern',
      isEligible: false,
      warnings
    };
  }

  if (seniority.level === 'Fresher') {
    warnings.push('Experience mismatch: Role is for freshers / 0 years (your target is ~2 years experience).');
    return {
      score: 15,
      status: 'Fresher / 0 years (Ineligible - target ~2 yrs)',
      level: 'Fresher',
      isEligible: false,
      warnings
    };
  }

  // B. Parse explicit numerical years from text (e.g., "2-4 years", "5+ years", "3 to 5 yrs", "8+ yrs")
  const expMatch = text.match(/(\d+)(?:\s*(?:-|to)\s*(\d+))?\s*(?:\+)?\s*(?:years?|yrs?)/i);
  
  if (!expMatch) {
    if (seniority.level === 'Senior') {
      warnings.push(`Seniority mismatch: Senior/Lead role implies 5+ years experience (your target is ~${target} years).`);
      return {
        score: 15,
        status: 'Senior / Lead role (Ineligible)',
        level: 'Senior',
        isEligible: false,
        warnings
      };
    }

    return {
      score: 70, // Neutral score for unstated experience
      status: 'Unknown (not specified in post)',
      level: seniority.level,
      isEligible: true,
      warnings: []
    };
  }

  const minYears = parseInt(expMatch[1], 10);
  const maxYears = expMatch[2] ? parseInt(expMatch[2], 10) : minYears;

  // Severe mismatch: 5+ or 8+ years (Senior / Lead / Architect)
  if (minYears >= 5) {
    warnings.push(`Experience Mismatch: requires ${minYears}+ years (your target is ~${target} years)`);
    return {
      score: 15,
      status: `Senior requirement (${minYears}+ years)`,
      level: 'Senior',
      isEligible: false,
      warnings
    };
  }

  // 0 years explicitly (fresher requirement)
  if (minYears === 0 && maxYears === 0) {
    warnings.push(`Experience mismatch: requires 0 years / fresher (your target is ~${target} years)`);
    return {
      score: 20,
      status: `Fresher requirement (0 years)`,
      level: 'Fresher',
      isEligible: false,
      warnings
    };
  }

  // Evaluation against target (~2 years):
  // Perfect fit: jobs asking for 1-3, 2-3, 2-4, 1-4 years
  if (minYears <= 3 && maxYears >= 1) {
    return {
      score: 100,
      status: `Matches target (${minYears}-${maxYears} years, target ~${target} yrs)`,
      level: seniority.level,
      isEligible: true,
      warnings: []
    };
  }

  // Moderate stretch: 4-5 years
  if (minYears >= 4 && minYears < 5) {
    warnings.push(`Experience stretch: requires ${minYears}+ years (your target is ~${target} years)`);
    return {
      score: 50,
      status: `Experience stretch (${minYears}+ years)`,
      level: 'Mid-level',
      isEligible: true,
      warnings
    };
  }

  return {
    score: 80,
    status: `${minYears}-${maxYears} years`,
    level: seniority.level,
    isEligible: true,
    warnings: []
  };
}

// 5. Location Fit & Remote Eligibility
function calibrateLocationFit(jobLocation = '', rawText = '', prefs = DEFAULT_USER_PREFERENCES) {
  const fullText = `${jobLocation} ${rawText}`.toLowerCase();
  const preferred = (prefs.preferredLocations || DEFAULT_USER_PREFERENCES.preferredLocations).map(l => l.toLowerCase());
  const warnings = [];

  // Check remote / work from home
  const isRemote = /\b(?:remote|work\s*from\s*home|wfh|anywhere|telecommute|pan\s*india)\b/i.test(fullText);
  if (isRemote) {
    return {
      score: 100,
      status: 'Remote eligible (100% fit)',
      isEligible: true,
      warnings: []
    };
  }

  // If specific location given, check against preferred list
  if (jobLocation && jobLocation.trim()) {
    const locLower = jobLocation.toLowerCase();
    const matchedCity = preferred.find(city => locLower.includes(city));
    if (matchedCity) {
      return {
        score: 100,
        status: `Preferred location (${jobLocation})`,
        isEligible: true,
        warnings: []
      };
    }

    // On-site in an unsupported location
    warnings.push(`Location constraint: On-site in ${jobLocation} (Preferred: Pune / Remote)`);
    return {
      score: 30,
      status: `Outside preferred location (${jobLocation})`,
      isEligible: true,
      warnings
    };
  }

  // Location unknown / not stated
  return {
    score: 70, // Neutral score, don't penalize missing info
    status: 'Unknown (not specified in post)',
    isEligible: true,
    warnings: []
  };
}

// Mandatory Requirement Checks (Legacy wrapper for compatibility)
function checkMandatoryRequirements(job = {}, prefs = DEFAULT_USER_PREFERENCES) {
  const expCheck = calibrateExperienceFit(job.experience || '', job.raw || '', job.title || '', prefs);
  const locCheck = calibrateLocationFit(job.location || '', job.raw || '', prefs);

  const unmetRequirements = [...expCheck.warnings, ...locCheck.warnings];
  return {
    isEligible: expCheck.isEligible && locCheck.isEligible,
    unmetRequirements
  };
}

// 6. Advanced Profile-Based Matching Algorithm
// Weight Distribution:
// - Required Skills: 45%
// - Role / Tech Match: 25%
// - Experience Fit: 15%
// - Location Fit: 10%
// - Preferred Skills: 5%
// Total: 100%
function scoreProfilesAdvanced(job = {}, userPrefs = DEFAULT_USER_PREFERENCES, profileDetails = []) {
  const prefs = { ...DEFAULT_USER_PREFERENCES, ...userPrefs };
  const rawText = String(job.raw || '');
  const title = String(job.title || '');

  const detected = separateRequiredAndPreferredSkills(rawText, title);
  const requiredSkills = detected.requiredSkills.length ? detected.requiredSkills : (job.requiredSkills || []);
  const preferredSkills = detected.preferredSkills.length ? detected.preferredSkills : (job.preferredSkills || []);
  const allSkills = detected.allSkills.length ? detected.allSkills : (job.skills || []);
  const roleClassification = classifyRole(title, rawText);
  const expFit = calibrateExperienceFit(job.experience || '', rawText, title, prefs);
  const locFit = calibrateLocationFit(job.location || '', rawText, prefs);

  const customProfiles = profileDetails.filter(p => p.isCustom && p.profileId && p.profileName && !PROFILES.some(base => base.id === p.profileId))
    .map(p => ({ id: p.profileId, name: p.profileName, resumeFile: p.resumeFile || '', displayName: p.displayName || p.resumeFile || '',
      coreSkills: [], supportedRoles: [], legacyKeywords: [],
      targetTitlesRegex: { test: value => String(value).trim().toLowerCase() === String(p.profileName).trim().toLowerCase() } }));
  return [...PROFILES, ...customProfiles].map(profile => {
    const details = profileDetails.find(p => p.profileId === profile.id && p.verifiedAt);
    const coreSkills = details && Array.isArray(details.skills)
      ? [...new Set(details.skills.flatMap(s => extractCanonicalSkills(s)))]
      : profile.coreSkills;
    const customTitleMatch = customProfiles.includes(profile) && profile.targetTitlesRegex.test(title) &&
      coreSkills.some(skill => allSkills.includes(skill));
    const roleMismatch = (roleClassification.isUnsupportedTech && !customTitleMatch) || roleClassification.isUnrelated;
    // A. Required Skills Score (45%)
    let matchedRequired = [];
    let missingRequired = [];

    if (requiredSkills.length > 0) {
      matchedRequired = requiredSkills.filter(s => coreSkills.includes(s));
      missingRequired = requiredSkills.filter(s => !coreSkills.includes(s));
    } else {
      matchedRequired = allSkills.filter(s => coreSkills.includes(s));
    }

    const reqScore = requiredSkills.length > 0
      ? (matchedRequired.length / requiredSkills.length) * 100
      : (matchedRequired.length > 0 ? 80 : 20);

    // B. Preferred Skills Score (5%)
    let matchedPreferred = [];
    let missingPreferred = [];
    if (preferredSkills.length > 0) {
      matchedPreferred = preferredSkills.filter(s => coreSkills.includes(s));
      missingPreferred = preferredSkills.filter(s => !coreSkills.includes(s));
    }
    const prefScore = preferredSkills.length > 0
      ? (matchedPreferred.length / preferredSkills.length) * 100
      : (coreSkills.some(s => allSkills.includes(s)) ? 75 : 50);

    // C. Role & Technology Match Score (25%)
    let roleScore = 0;
    const isSupportedRole = profile.supportedRoles.includes(roleClassification.category);

    if (roleMismatch) {
      // Severe mismatch: Python, React Native mobile, Java, etc.
      roleScore = 0;
    } else if (
      (roleClassification.category === 'fullstack' && profile.id === 'fullstack') ||
      (roleClassification.category === 'backend' && profile.id === 'nodejs') ||
      (roleClassification.category === 'frontend_react' && profile.id === 'react') ||
      (roleClassification.category === 'frontend_angular' && profile.id === 'angular') ||
      profile.targetTitlesRegex.test(title)
    ) {
      roleScore = 100;
    } else if (isSupportedRole) {
      roleScore = 80;
    } else if (roleClassification.category === 'general_web') {
      roleScore = 65;
    } else {
      roleScore = 20;
    }

    // D. Experience Fit Score (15%)
    const expScore = expFit.score;

    // E. Location Fit Score (10%)
    const locScore = locFit.score;

    // F. Legacy Keyword Score (for reference display)
    const legacyMatched = (profile.legacyKeywords || []).filter(kw => {
      const reg = new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      return reg.test(rawText) || reg.test(title);
    });
    const legacyScore = Math.min(Math.round((legacyMatched.length / Math.max(profile.legacyKeywords.length * 0.4, 4)) * 100), 100);

    // Weighted Total Score:
    const rawScore = Math.round(
      (reqScore * 0.45) +
      (roleScore * 0.25) +
      (expScore * 0.15) +
      (locScore * 0.10) +
      (prefScore * 0.05)
    );
    let finalScore = rawScore;

    // Fundamental Mismatch Safeguard:
    // If the role is fundamentally unrelated, unsupported tech (Python/React Native/Java),
    // OR if experience/seniority is ineligible (Intern, Fresher, Senior 5+),
    // a high skills score must NEVER hide the mismatch!
    if (roleMismatch || !expFit.isEligible) {
      finalScore = Math.min(finalScore, 28);
    }

    // Collect unmet requirements
    const unmetRequirements = [];
    if (roleMismatch && roleClassification.isUnsupportedTech && roleClassification.reason) {
      unmetRequirements.push(roleClassification.reason);
    }
    if (expFit.warnings.length) {
      unmetRequirements.push(...expFit.warnings);
    }
    if (locFit.warnings.length) {
      unmetRequirements.push(...locFit.warnings);
    }

    const isEligible = !roleMismatch && expFit.isEligible;

    // Determine clear recommendation ('Apply' vs 'Do not apply') with explainable Why & Gaps
    let recommendation = 'Apply';
    let why = '';
    let gaps = '';

    if (roleMismatch) {
      recommendation = 'Do not apply';
      why = roleClassification.reason || `The position requires ${roleClassification.label}, which does not match the available CV profiles.`;
    } else if (!expFit.isEligible) {
      recommendation = 'Do not apply';
      why = expFit.warnings[0] || `Role level mismatch (${expFit.status}, target is ~${prefs.targetExperienceYears} years).`;
    } else if (!matchedRequired.length && !matchedPreferred.length) {
      recommendation = 'Do not apply';
      why = 'No matching skills were identified. Review the job requirements and CV details.';
    } else if (finalScore < 60) {
      recommendation = 'Do not apply';
      why = `Low overall alignment (${finalScore}%): insufficient match with ${profile.name} requirements.`;
    } else {
      recommendation = 'Apply';
      const matchedList = matchedRequired.length > 0 ? matchedRequired : matchedPreferred;
      const matchedPhrase = matchedList.slice(0, 3).join(' and ');
      why = matchedPhrase ? `Matching skills include ${matchedPhrase}. Review the experience and location details below.` : 'The role and experience align with the profile. No matching skills were identified.';
    }

    if (missingRequired.length > 0) {
      gaps = `${missingRequired.join(', ')} is missing from the listed skills.`;
    } else if (missingPreferred.length > 0) {
      gaps = `${missingPreferred.join(', ')} is missing from preferred skills.`;
    } else {
      gaps = 'None. All detected skills match profile.';
    }

    // Build human-readable explainable summary
    const expParts = [];
    if (requiredSkills.length > 0) {
      expParts.push(`${matchedRequired.length}/${requiredSkills.length} required skills`);
    } else {
      expParts.push(`${matchedRequired.length} core skills matched`);
    }

    if (preferredSkills.length > 0) {
      expParts.push(`${matchedPreferred.length}/${preferredSkills.length} preferred`);
    }

    expParts.push(`Role: ${roleClassification.label}`);
    expParts.push(`Exp: ${expFit.status}`);
    expParts.push(`Loc: ${locFit.status}`);

    const explanation = expParts.join(' · ');

    // Build Structured Evidence Attribution
    const evidence = [];
    matchedRequired.forEach(skill => {
      evidence.push({ skill, status: 'matched', importance: 'required' });
    });
    matchedPreferred.forEach(skill => {
      evidence.push({ skill, status: 'matched', importance: 'preferred' });
    });
    missingRequired.forEach(skill => {
      evidence.push({ skill, status: 'missing', importance: 'required' });
    });
    missingPreferred.forEach(skill => {
      evidence.push({ skill, status: 'missing', importance: 'preferred' });
    });

    // Data Confidence Indicator (Separates completeness from match score)
    let confidenceScore = 100;
    const confidenceWarnings = [];
    if (!job.experience || expFit.status.includes('Unknown')) {
      confidenceScore -= 20;
      confidenceWarnings.push('Experience not specified');
    }
    if (!job.company) {
      confidenceScore -= 15;
      confidenceWarnings.push('Company not detected');
    }
    if (requiredSkills.length === 0 && allSkills.length < 3) {
      confidenceScore -= 25;
      confidenceWarnings.push('Sparse skills in posting');
    }
    const confidenceLevel = confidenceScore >= 80 ? 'High' : confidenceScore >= 55 ? 'Medium' : 'Low';

    return {
      id: profile.id,
      name: profile.name,
      resumeFile: profile.resumeFile,
      displayName: profile.displayName,
      score: finalScore,
      rawScore,
      recommendation,
      why,
      gaps,
      confidence: {
        level: confidenceLevel,
        score: Math.max(confidenceScore, 20),
        warnings: confidenceWarnings
      },
      evidence,
      matchedSkills: [...new Set([...matchedRequired, ...matchedPreferred])],
      missingSkills: missingRequired,
      legacyScore,
      breakdown: {
        requiredSkills: {
          total: requiredSkills.length,
          matched: matchedRequired,
          missing: missingRequired,
          score: Math.round(reqScore)
        },
        preferredSkills: {
          total: preferredSkills.length,
          matched: matchedPreferred,
          missing: missingPreferred,
          score: Math.round(prefScore)
        },
        roleMatch: {
          category: roleClassification.category,
          label: roleClassification.label,
          score: Math.round(roleScore)
        },
        experienceFit: {
          status: expFit.status,
          score: Math.round(expScore)
        },
        locationFit: {
          status: locFit.status,
          score: Math.round(locScore)
        }
      },
      unmetRequirements,
      isEligible,
      seniorityLevel: expFit.level || 'Mid-level',
      roleClassification: roleClassification.category,
      explanation
    };
  }).sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.rawScore !== a.rawScore) return b.rawScore - a.rawScore;
    return (b.breakdown?.roleMatch?.score || 0) - (a.breakdown?.roleMatch?.score || 0);
  });
}

// 7. Job Description Quality Validation
function validateJobDescription(rawText = '', sourceUrl = '', parsed = {}) {
  const text = String(rawText || '').trim();
  const warnings = [];

  if (!text || text.length < 35) {
    return {
      isValid: false,
      error: 'Job description is too short (minimum 35 characters required). Please paste a complete job posting.',
      warnings: [],
      checks: { qualityScore: 0, isRelevant: false }
    };
  }

  const jobKeywords = /\b(?:hiring|job|opening|vacancy|role|position|developer|engineer|programmer|frontend|front-end|backend|back-end|full\s*stack|fullstack|software|intern|requirements?|responsibilities|experience|exp|skills?|stack|salary|ctc|apply|send\s*resume|send\s*cv|email|remote|hybrid|onsite|urgent|looking\s*for)\b/i;
  const techKeywords = /\b(?:node(?:\.?js)?|react(?:\.?js)?|angular|javascript|typescript|python|java|html|css|express|mongodb|sql|postgres|aws|docker|git|api|rest)\b/i;

  const hasJobKeyword = jobKeywords.test(text);
  const hasTechKeyword = techKeywords.test(text);

  if (!hasJobKeyword && !hasTechKeyword) {
    return {
      isValid: false,
      error: 'The pasted text does not appear to be a relevant tech job description. Please provide a post with role details, skills, or job requirements.',
      warnings: [],
      checks: { qualityScore: 10, isRelevant: false }
    };
  }

  const title = parsed.title || '';
  const company = parsed.company || '';
  const email = parsed.email || '';
  const skills = parsed.skills || [];
  const experience = parsed.experience || '';
  const url = parsed.url || sourceUrl || '';

  if (!title || title.length < 3) {
    warnings.push('Job title could not be identified automatically.');
  }

  if (!company) {
    warnings.push('Company name not detected (will use generic greeting).');
  }

  if (!email && !url) {
    warnings.push('Recruiter email not detected and no application link provided.');
  } else if (!email) {
    warnings.push('Recruiter email not detected (application link is present).');
  }

  if (!skills || skills.length === 0) {
    warnings.push('No recognized tech skills detected.');
  }

  if (!experience) {
    warnings.push('Experience requirement not specified (marked as Unknown).');
  }

  let qualityScore = 30;
  if (title) qualityScore += 20;
  if (company) qualityScore += 15;
  if (skills.length > 0) qualityScore += 15;
  if (email || url) qualityScore += 10;
  if (experience) qualityScore += 10;

  return {
    isValid: true,
    error: null,
    warnings,
    checks: {
      hasTitle: Boolean(title),
      hasCompany: Boolean(company),
      hasSkills: skills.length > 0,
      hasExperience: Boolean(experience),
      hasEmail: Boolean(email),
      hasUrl: Boolean(url),
      isRelevant: true,
      qualityScore: Math.min(qualityScore, 100)
    }
  };
}

// 8. Role-Specific Professional Email Templates (Authentic Job Data)
function buildRoleSpecificEmail(job = {}, rankingProfile = {}, userSettings = {}) {
  const verified = Boolean(userSettings.verifiedAt);
  const applicant = verified ? String(userSettings.name || '').trim() : '';
  const roleTitle = job.title?.trim() || '';
  const position = roleTitle ? `the ${roleTitle} position` : 'the advertised position';
  const companyPhrase = job.company && job.company.trim() ? ` at ${job.company.trim()}` : '';
  const matchedReq = rankingProfile.breakdown?.requiredSkills?.matched || [];
  const matchedPref = rankingProfile.breakdown?.preferredSkills?.matched || [];
  const verifiedSkills = verified && Array.isArray(userSettings.skills) ? userSettings.skills : [];
  const skillKey = s => (extractCanonicalSkills(String(s))[0] || String(s)).toLowerCase();
  const matched = new Set([...matchedReq, ...matchedPref, ...(job.requiredSkills || []), ...(job.preferredSkills || [])].map(skillKey));
  const skills = [...new Set(verifiedSkills.filter(s => matched.has(skillKey(s))))];
  const paragraphs = [`I am writing to express my interest in ${position}${companyPhrase}.`];
  const role = /\bmern\b/i.test(roleTitle) ? 'MERN' : /\bmean\b/i.test(roleTitle) ? 'MEAN' :
    /node(?:\.js|js)?|backend|back.end/i.test(roleTitle) ? 'backend' : /angular/i.test(roleTitle) ? 'angular' :
    /react/i.test(roleTitle) ? 'react' : /full\s*stack/i.test(roleTitle) ? 'fullstack' : 'general';
  const openings = {
    backend: 'The backend work described in the posting aligns with my experience in',
    react: 'My frontend experience includes', angular: 'My Angular and frontend experience includes',
    MERN: 'My MERN related experience includes', MEAN: 'My MEAN related experience includes',
    fullstack: 'My full stack experience includes', general: 'My relevant experience includes'
  };
  if (skills.length) paragraphs.push(`${openings[role]} ${skills.slice(0, 5).join(', ')}.`);
  if (verified && userSettings.experienceSummary) paragraphs.push(String(userSettings.experienceSummary).trim());
  if (verified && userSettings.projectExperience) {
    const relevant = String(userSettings.projectExperience).split(/[\n;]+/).map(s => s.trim()).filter(Boolean)
      .filter(s => skills.some(skill => skillKey(s).includes(skillKey(skill))) ||
        (['backend', 'MERN', 'MEAN', 'fullstack'].includes(role) && /\bapis?\b/i.test(s)) ||
        (roleTitle && s.toLowerCase().includes(roleTitle.toLowerCase()))).slice(0, 2);
    if (relevant.length) paragraphs.push(`Relevant project work: ${relevant.join(' ')}`);
  }
  paragraphs.push('Please find my resume attached for your consideration. I would welcome the opportunity to discuss my suitability for this role.');
  const contact = verified ? [applicant, userSettings.phone, userSettings.email, userSettings.linkedin].filter(Boolean) : [];
  const closing = contact.length ? ['Best regards,', ...contact].join('\n') : '';
  const subject = `Application for ${roleTitle || 'the advertised role'}${job.company ? ` – ${job.company.trim()}` : applicant ? ` – ${applicant}` : ''}`;
  const greeting = job.details?.recruiterName ? `Dear ${job.details.recruiterName},` : 'Dear Hiring Team,';
  const body = [greeting, ...paragraphs, closing].filter(Boolean).join('\n\n');
  const coverLetter = [greeting, ...paragraphs.slice(0, -1), 'I would appreciate the opportunity to discuss how my background fits the role.', closing].filter(Boolean).join('\n\n');
  return { subject, body, coverLetter };
}

module.exports = {
  CANONICAL_SKILLS,
  DEFAULT_USER_PREFERENCES,
  PROFILES,
  extractCanonicalSkills,
  separateRequiredAndPreferredSkills,
  classifyRole,
  detectSeniorityLevel,
  calibrateExperienceFit,
  calibrateLocationFit,
  checkMandatoryRequirements,
  scoreProfilesAdvanced,
  validateJobDescription,
  buildRoleSpecificEmail
};
