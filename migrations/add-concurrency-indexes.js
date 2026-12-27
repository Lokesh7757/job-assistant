/**
 * Non-destructive migration script for JF-134 concurrency indexes.
 *
 * Inspects existing data for conflicts BEFORE creating partial unique indexes:
 *   1. applications:    uniq_application_job_sent
 *      { jobId: 1, status: 1 } unique where { status: 'Email sent' }
 *   2. emailattempts:   uniq_attempt_inflight_key
 *      { idempotencyKey: 1, status: 1 } unique where { status: 'in_flight' }
 *   3. scheduledevents: uniq_active_scheduled_event_per_job
 *      { jobId: 1 } unique where { status: { $in: ['pending', 'claimed'] } }
 *
 * Safety guarantees:
 *   - NEVER drops collections or deletes/modifies historical records.
 *   - Refuses to create an index if duplicate conflicts exist for that index
 *     and reports the conflicting IDs for operator review.
 *   - Supports --dry-run (no index writes).
 *
 * Usage:
 *   node migrations/add-concurrency-indexes.js --dry-run
 *   node migrations/add-concurrency-indexes.js
 */
require('dotenv').config();
const mongoose = require('mongoose');

async function inspectAndEnsureConcurrencyIndexes(nativeDb, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const appsCol = nativeDb.collection('applications');
  const attemptsCol = nativeDb.collection('emailattempts');
  const eventsCol = nativeDb.collection('scheduledevents');

  const report = {
    dryRun,
    conflicts: {
      applications: [],
      emailAttempts: [],
      scheduledEvents: []
    },
    indexesCreated: [],
    indexesSkipped: []
  };

  // 1. Inspect duplicate 'Email sent' applications for the same jobId
  report.conflicts.applications = await appsCol.aggregate([
    { $match: { status: 'Email sent' } },
    { $group: { _id: { jobId: '$jobId', status: '$status' }, count: { $sum: 1 }, appIds: { $push: '$appId' } } },
    { $match: { count: { $gt: 1 } } }
  ]).toArray();

  // 2. Inspect duplicate 'in_flight' EmailAttempt records for the same idempotencyKey
  report.conflicts.emailAttempts = await attemptsCol.aggregate([
    { $match: { status: 'in_flight' } },
    { $group: { _id: { idempotencyKey: '$idempotencyKey', status: '$status' }, count: { $sum: 1 }, attemptIds: { $push: '$attemptId' } } },
    { $match: { count: { $gt: 1 } } }
  ]).toArray();

  // 3. Inspect multiple active ('pending' | 'claimed') ScheduledEvent records for the same jobId
  report.conflicts.scheduledEvents = await eventsCol.aggregate([
    { $match: { status: { $in: ['pending', 'claimed'] } } },
    { $group: { _id: '$jobId', count: { $sum: 1 }, eventIds: { $push: '$eventId' } } },
    { $match: { count: { $gt: 1 } } }
  ]).toArray();

  const specs = [
    {
      collection: appsCol,
      name: 'uniq_application_job_sent',
      conflicts: report.conflicts.applications,
      key: { jobId: 1, status: 1 },
      options: {
        unique: true,
        partialFilterExpression: { status: 'Email sent' },
        name: 'uniq_application_job_sent'
      }
    },
    {
      collection: attemptsCol,
      name: 'uniq_attempt_inflight_key',
      conflicts: report.conflicts.emailAttempts,
      key: { idempotencyKey: 1, status: 1 },
      options: {
        unique: true,
        partialFilterExpression: { status: 'in_flight' },
        name: 'uniq_attempt_inflight_key'
      }
    },
    {
      collection: eventsCol,
      name: 'uniq_active_scheduled_event_per_job',
      conflicts: report.conflicts.scheduledEvents,
      key: { jobId: 1 },
      options: {
        unique: true,
        partialFilterExpression: { status: { $in: ['pending', 'claimed'] } },
        name: 'uniq_active_scheduled_event_per_job'
      }
    }
  ];

  for (const spec of specs) {
    if (spec.conflicts.length > 0) {
      report.indexesSkipped.push({ name: spec.name, reason: `${spec.conflicts.length} conflict group(s) found` });
      continue;
    }
    if (dryRun) {
      report.indexesSkipped.push({ name: spec.name, reason: 'dry-run' });
      continue;
    }
    await spec.collection.createIndex(spec.key, spec.options);
    report.indexesCreated.push(spec.name);
  }

  return report;
}

if (require.main === module) {
  const dryRun = process.argv.includes('--dry-run');
  const uri = process.env.JOBFLOW_MONGODB_TEST_URI || process.env.MONGODB_URI;
  if (!uri) {
    console.error('Error: Set JOBFLOW_MONGODB_TEST_URI or MONGODB_URI before running this migration.');
    process.exit(1);
  }
  (async () => {
    await mongoose.connect(uri, { autoIndex: false });
    try {
      const report = await inspectAndEnsureConcurrencyIndexes(mongoose.connection.db, { dryRun });
      console.log(JSON.stringify(report, null, 2));
      const hasConflicts =
        report.conflicts.applications.length > 0 ||
        report.conflicts.emailAttempts.length > 0 ||
        report.conflicts.scheduledEvents.length > 0;
      if (hasConflicts) process.exitCode = 2;
    } finally {
      await mongoose.disconnect();
    }
  })().catch(err => {
    console.error(JSON.stringify({ event: 'migration_failed', error: err.message }));
    process.exit(1);
  });
}

module.exports = { inspectAndEnsureConcurrencyIndexes };
