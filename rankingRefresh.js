const crypto = require('crypto');
const { scoreProfilesAdvanced } = require('./matchingEngine');

function rankingInputKey(parsed = {}, profiles = []) {
  const skills = profiles.filter(p => p.verifiedAt).map(p => ({ id: p.profileId,
    skills: [...new Set((p.skills || []).map(s => String(s).trim().toLowerCase()))].sort() }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const customProfiles = profiles.filter(p => p.isCustom).map(p => ({ id: p.profileId, name: p.profileName || '',
    resumeFile: p.resumeFile || '', displayName: p.displayName || '' })).sort((a, b) => a.id.localeCompare(b.id));
  const input = { version: 2, title: parsed.title || '', raw: parsed.raw || '', experience: parsed.experience || '',
    location: parsed.location || '', company: parsed.company || '', skills, customProfiles };
  return crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

// A persisted input key makes interrupted refreshes resumable and repeated requests idempotent.
async function performRefresh(db, maxPasses) {
  const result = { updated: 0, unchanged: 0, pending: 0 };
  for (let pass = 0; pass < maxPasses; pass++) {
    const profiles = await db.getCandidateProfiles();
    const jobs = await db.getAllJobs();
    let conflicts = 0;
    result.unchanged = 0;
    result.pending = 0;
    for (const job of jobs) {
      if (!job.parsed || job.isTelegramConfig || job.isArchivedDuplicate) continue;
      if (!profiles.length && !job.rankingInputKey) { result.unchanged++; continue; }
      const key = rankingInputKey(job.parsed, profiles);
      if (job.rankingInputKey === key) { result.unchanged++; continue; }
      try {
        const ranking = scoreProfilesAdvanced(job.parsed, undefined, profiles);
        if (await db.updateJobRankingIfCurrent(job, ranking, key)) result.updated++;
        else conflicts++;
      } catch { result.pending++; }
    }
    const latest = await db.getCandidateProfiles();
    const changed = rankingInputKey({}, profiles) !== rankingInputKey({}, latest);
    if (!conflicts && !changed) return result;
    if (pass === maxPasses - 1) result.pending += conflicts + (changed ? 1 : 0);
  }
  return result;
}

const activeRefreshes = new WeakMap();
function refreshSavedRankings(db, maxPasses = 3) {
  if (activeRefreshes.has(db)) return activeRefreshes.get(db);
  const promise = performRefresh(db, maxPasses).finally(() => activeRefreshes.delete(db));
  activeRefreshes.set(db, promise);
  return promise;
}

module.exports = { rankingInputKey, refreshSavedRankings };
