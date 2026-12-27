const assert = require('assert');
const { scoreProfilesAdvanced } = require('../../matchingEngine');
const { rankingInputKey } = require('../../rankingRefresh');

const job = { title: 'Python Developer', raw: 'Python Developer\nRequired skills: Python\nExperience: 2-4 years', experience: '2-4 years' };
const profile = { profileId: 'custom-example', profileName: 'Python Developer', isCustom: true,
  resumeFile: 'example.pdf', verifiedAt: new Date(), skills: ['Python'] };
const ranked = scoreProfilesAdvanced(job, undefined, [profile]);
assert.strictEqual(ranked.length, 5);
assert.strictEqual(ranked[0].id, profile.profileId);
assert.ok(ranked[0].breakdown.requiredSkills.matched.includes('Python'));
assert.notStrictEqual(rankingInputKey(job, []), rankingInputKey(job, [profile]));
const unverified = scoreProfilesAdvanced(job, undefined, [{ ...profile, verifiedAt: null }]).find(p => p.id === profile.profileId);
assert.strictEqual(unverified.recommendation, 'Do not apply');
console.log('Custom profile ranking checks passed');
