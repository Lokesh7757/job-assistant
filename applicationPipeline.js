const crypto = require('crypto');

const STAGES = ['Discovered', 'Shortlisted', 'Ready to Apply', 'Applied', 'Follow-up Due', 'Interview', 'Offer', 'Rejected', 'Withdrawn'];
const TRANSITIONS = {
  Discovered: ['Shortlisted', 'Ready to Apply', 'Rejected', 'Withdrawn'],
  Shortlisted: ['Discovered', 'Ready to Apply', 'Rejected', 'Withdrawn'],
  'Ready to Apply': ['Shortlisted', 'Applied', 'Rejected', 'Withdrawn'],
  Applied: ['Follow-up Due', 'Interview', 'Offer', 'Rejected', 'Withdrawn'],
  'Follow-up Due': ['Applied', 'Interview', 'Offer', 'Rejected', 'Withdrawn'],
  Interview: ['Follow-up Due', 'Offer', 'Rejected', 'Withdrawn'],
  Offer: ['Rejected', 'Withdrawn'],
  Rejected: [],
  Withdrawn: []
};

function todayInIndia(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const value = type => parts.find(p => p.type === type).value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}

function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function addBusinessDays(value, count) {
  if (!isDate(value) || !Number.isInteger(count) || count < 1 || count > 30) throw new Error('Invalid follow-up date or interval.');
  const date = new Date(`${value}T00:00:00Z`);
  while (count > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) count--;
  }
  return date.toISOString().slice(0, 10);
}

function getPipeline(job = {}) {
  const legacy = { Saved: 'Shortlisted', 'Applied manually': 'Applied', Interview: 'Interview', Rejected: 'Rejected' };
  const stored = job.pipeline || {};
  return {
    stage: STAGES.includes(stored.stage) ? stored.stage : (legacy[job.status] || 'Discovered'),
    revision: Number.isInteger(stored.revision) ? stored.revision : 0,
    appliedAt: stored.appliedAt || '',
    followUpAt: stored.followUpAt || '',
    followUpBusinessDays: stored.followUpBusinessDays || 4,
    notes: stored.notes || '',
    recruiterName: stored.recruiterName || '',
    recruiterEmail: stored.recruiterEmail || '',
    recruiterResponse: stored.recruiterResponse || '',
    timeline: Array.isArray(stored.timeline) ? stored.timeline : []
  };
}

function updatePipeline(job, input = {}, now = new Date()) {
  const current = getPipeline(job);
  const next = { ...current, timeline: [...current.timeline] };
  if (input.revision !== current.revision) throw Object.assign(new Error('Application changed. Refresh and try again.'), { status: 409 });
  if (input.stage !== undefined && input.stage !== current.stage) {
    if (!TRANSITIONS[current.stage].includes(input.stage)) throw Object.assign(new Error('This application status transition is not allowed.'), { status: 400 });
    next.stage = input.stage;
  }
  if (input.followUpBusinessDays !== undefined) {
    const days = Number(input.followUpBusinessDays);
    if (!Number.isInteger(days) || days < 1 || days > 30) throw Object.assign(new Error('Follow-up interval must be 1 to 30 business days.'), { status: 400 });
    next.followUpBusinessDays = days;
  }
  for (const key of ['notes', 'recruiterName', 'recruiterEmail', 'recruiterResponse']) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== 'string' || input[key].length > 5000) throw Object.assign(new Error('Application details must be text of at most 5000 characters.'), { status: 400 });
      next[key] = input[key].trim();
    }
  }
  for (const key of ['appliedAt', 'followUpAt']) {
    if (input[key] !== undefined) {
      if (input[key] && !isDate(input[key])) throw Object.assign(new Error('Dates must use YYYY-MM-DD.'), { status: 400 });
      next[key] = input[key] || '';
    }
  }
  if (next.stage === 'Applied' && current.stage !== 'Applied' && !next.appliedAt) next.appliedAt = todayInIndia(now);
  if (next.stage === 'Applied' && next.appliedAt && !next.followUpAt && input.followUpAt === undefined) {
    next.followUpAt = addBusinessDays(next.appliedAt, next.followUpBusinessDays);
  }
  const changes = Object.keys(next).filter(key => !['revision', 'timeline'].includes(key) && next[key] !== current[key]);
  if (!changes.length) return current;
  next.revision++;
  next.timeline.push({ id: crypto.randomUUID(), at: now.toISOString(), type: next.stage !== current.stage ? 'stage_changed' : 'details_updated', from: current.stage, to: next.stage, changes: changes.map(field => ({ field, from: current[field], to: next[field] })) });
  return next;
}

module.exports = { STAGES, TRANSITIONS, todayInIndia, addBusinessDays, getPipeline, updatePipeline };
