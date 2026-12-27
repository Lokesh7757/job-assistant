/**
 * Dedicated, non-destructive migration script for JobSendLock unique index.
 *
 * Scope:
 *   - ONLY inspects and creates index on collection `jobsendlocks`:
 *       uniq_jobsendlocks_jobId: { jobId: 1 } (unique: true)
 *   - Does NOT execute migrations/add-concurrency-indexes.js.
 *   - Does NOT create or modify uniq_application_job_sent or any other collection.
 *   - NEVER deletes, merges, or modifies existing documents.
 *   - Fails safely (exit code 2) if duplicate jobId records exist.
 *
 * Usage:
 *   node migrations/add-jobsendlock-index.js --dry-run
 *   node migrations/add-jobsendlock-index.js
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { configureJf144Dns, assertMigrationDatabase, safeMongoErrorDetails } = require('../config/mongo-safety');

const COLLECTION_NAME = 'jobsendlocks';
const INDEX_NAME = 'uniq_jobsendlocks_jobId';
const INDEX_KEY = { jobId: 1 };
const INDEX_OPTIONS = { unique: true, name: INDEX_NAME };

async function verifyJobSendLockIndex(nativeDb) {
  const col = nativeDb.collection(COLLECTION_NAME);
  let indexes = [];
  try {
    indexes = await col.indexes();
  } catch (err) {
    // MongoDB returns NamespaceNotFound (code 26) if the collection does not exist yet.
    if (err && (err.code === 26 || /ns does not exist|NamespaceNotFound/i.test(err.message || ''))) {
      return { ok: false, exists: false, index: null, reason: `Collection '${COLLECTION_NAME}' does not exist yet.` };
    }
    throw err;
  }
  const match = indexes.find(
    idx => idx && idx.unique === true && idx.key && idx.key.jobId === 1 && Object.keys(idx.key).length === 1 && !idx.partialFilterExpression
  );
  if (!match) {
    return {
      ok: false,
      exists: false,
      index: null,
      reason: `Required unique index '${INDEX_NAME}' on ${COLLECTION_NAME}.{ jobId: 1 } is missing.`
    };
  }
  return { ok: true, exists: true, index: match, reason: '' };
}

async function ensureJobSendLockIndex(nativeDb, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const col = nativeDb.collection(COLLECTION_NAME);

  const report = {
    collection: COLLECTION_NAME,
    indexName: INDEX_NAME,
    dryRun,
    duplicateJobIds: [],
    alreadyPresent: false,
    indexCreated: false,
    indexSkippedReason: ''
  };

  // Preflight: detect duplicate jobId documents BEFORE attempting index creation.
  let dupGroups = [];
  try {
    dupGroups = await col.aggregate([
      { $group: { _id: '$jobId', count: { $sum: 1 }, ids: { $push: '$_id' } } },
      { $match: { count: { $gt: 1 } } }
    ]).toArray();
  } catch (err) {
    if (!(err && (err.code === 26 || /ns does not exist|NamespaceNotFound/i.test(err.message || '')))) {
      throw err;
    }
  }

  if (dupGroups.length > 0) {
    report.duplicateJobIds = dupGroups.map(g => ({
      jobId: g._id,
      count: g.count,
      documentIds: (g.ids || []).map(String)
    }));
    report.indexSkippedReason = `${dupGroups.length} duplicate jobId group(s) found; no records modified.`;
    return report;
  }

  const verification = await verifyJobSendLockIndex(nativeDb);
  if (verification.ok) {
    report.alreadyPresent = true;
    report.indexSkippedReason = `Unique index '${verification.index.name}' already exists.`;
    return report;
  }

  if (dryRun) {
    report.indexSkippedReason = 'dry-run';
    return report;
  }

  await col.createIndex(INDEX_KEY, INDEX_OPTIONS);
  report.indexCreated = true;
  return report;
}

if (require.main === module) {
  const dryRun = process.argv.includes('--dry-run');
  const uri = (process.env.JOBFLOW_MONGODB_TEST_URI || process.env.MONGODB_URI || '').trim();
  if (!uri) {
    console.error('Error: Set JOBFLOW_MONGODB_TEST_URI or MONGODB_URI before running this migration.');
    process.exit(1);
  }
  (async () => {
    assertMigrationDatabase(uri);
    configureJf144Dns();
    await mongoose.connect(uri, { autoIndex: false });
    try {
      if (mongoose.connection.db.databaseName.toLowerCase() === 'job_assistant') {
        throw new Error('Migration refused: Production database job_assistant is prohibited.');
      }
      const report = await ensureJobSendLockIndex(mongoose.connection.db, { dryRun });
      console.log(JSON.stringify(report, null, 2));
      if (report.duplicateJobIds.length > 0) {
        process.exitCode = 2;
      }
    } finally {
      await mongoose.disconnect();
    }
  })().catch(err => {
    console.error(JSON.stringify({ event: 'jobsendlock_migration_failed', ...safeMongoErrorDetails(err, 'migration') }));
    process.exit(1);
  });
}

module.exports = {
  COLLECTION_NAME,
  INDEX_NAME,
  INDEX_KEY,
  INDEX_OPTIONS,
  verifyJobSendLockIndex,
  ensureJobSendLockIndex
};
