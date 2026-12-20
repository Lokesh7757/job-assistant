// Public pages are read in the browser only when cross-origin access is permitted.
// No signed-in session is sent. A restrictive robots file causes a fallback to pasted text.
async function readPublicJobPage(value) {
  let url;
  try { url = new URL(value); } catch { return { status: 'Enter a full URL beginning with https:// or http://.' }; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return { status: 'Enter a public HTTP or HTTPS URL.' };
  if (/(^|\.)linkedin\.com$/i.test(url.hostname)) return { status: 'LinkedIn page reading is unavailable. The pasted description will be used.' };
  try {
    const options = { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000) };
    const robots = await fetch(new URL('/robots.txt', url), options);
    if (!robots.ok && robots.status !== 404) throw new Error('Page rules unavailable');
    if (robots.ok) {
      const rules = await robots.text();
      if (/^\s*disallow\s*:\s*[^\s#]+/im.test(rules)) return { status: 'This site publishes reading restrictions. The pasted description will be used.' };
    }
    const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Page unavailable');
    const html = await response.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const findPosting = item => {
      if (!item || typeof item !== 'object') return null;
      if ([item['@type']].flat().includes('JobPosting')) return item;
      for (const value of Object.values(item)) { const found = findPosting(value); if (found) return found; }
      return null;
    };
    let posting;
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try { posting = findPosting(JSON.parse(script.textContent)); } catch {}
      if (posting) break;
    }
    const plain = value => {
      const body = new DOMParser().parseFromString(String(value || ''), 'text/html').body;
      body.querySelectorAll('br, p, div, li, h1, h2, h3').forEach(el => el.append('\n'));
      return body.textContent.trim();
    };
    let text;
    if (posting) {
      const location = [posting.jobLocation].flat().filter(Boolean).map(p => {
        const a = p.address || {}; return [a.addressLocality, a.addressRegion, a.addressCountry].filter(v => typeof v === 'string').join(', ');
      }).filter(Boolean).join('; ');
      text = [posting.title && `Job title: ${plain(posting.title)}`, posting.hiringOrganization?.name && `Company: ${plain(posting.hiringOrganization.name)}`,
        location && `Location: ${location}`, posting.jobLocationType === 'TELECOMMUTE' && 'Work mode: Remote',
        posting.experienceRequirements && `Experience: ${plain(posting.experienceRequirements)}`, plain(posting.description)].filter(Boolean).join('\n');
    } else {
      doc.querySelectorAll('script, style, nav, header, footer').forEach(el => el.remove());
      text = plain((doc.querySelector('main, article') || doc.body).innerHTML);
      const signals = [/\b(?:developer|engineer|job title|position)\b/i, /\b(?:requirements|qualifications|experience)\b/i,
        /\b(?:responsibilities|apply|application)\b/i].filter(pattern => pattern.test(text)).length;
      if (signals < 2) throw new Error('No recognizable job posting');
    }
    if (text.length < 35) throw new Error('No job details found');
    return { text: text.slice(0, 30000), status: 'Public page read. Pasted details take priority.' };
  } catch { return { status: 'This page could not be read in your browser. The pasted description will be used.' }; }
}
