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
 *   - NEVER falls back from one MongoDB URI env var to another.
 *   - Production (`job_assistant`) is refused by default unless BOTH
 *     `--production` AND `--allow-production` are explicitly provided.
 *
 * Usage:
 *   Non-production (uses JOBFLOW_MONGODB_TEST_URI only):
 *     node migrations/add-jobsendlock-index.js --dry-run
 *     node migrations/add-jobsendlock-index.js
 *
 *   Production read-only inspection (uses MONGODB_URI only):
 *     node migrations/add-jobsendlock-index.js --production --allow-production --dry-run
 *
 *   Production index creation after approval (uses MONGODB_URI only):
 *     node migrations/add-jobsendlock-index.js --production --allow-production
 */
require('dotenv').config();
const mongoose = require('mongoose');
const {
  configureJf144Dns,
  databaseNameFromUri,
  assertMigrationDatabase,
  safeMongoErrorDetails
} = require('../config/mongo-safety');

const COLLECTION_NAME = 'jobsendlocks';
const INDEX_NAME = 'uniq_jobsendlocks_jobId';
const INDEX_KEY = { jobId: 1 };
const INDEX_OPTIONS = { unique: true, name: INDEX_NAME };
const PRODUCTION_DATABASE = 'job_assistant';

async function listCollectionIndexesSafe(col) {
  try {
    if (typeof col.listIndexes === 'function') {
      return await col.listIndexes().toArray();
    }
    return await col.indexes();
  } catch (err) {
    // MongoDB returns NamespaceNotFound (code 26) if the collection does not exist yet.
    if (err && (err.code === 26 || /ns does not exist|NamespaceNotFound/i.test(err.message || ''))) {
      return null;
    }
    throw err;
  }
}

function isExactJobSendLockIndex(idx) {
  return Boolean(
    idx &&
    idx.name === INDEX_NAME &&
    idx.unique === true &&
    idx.key &&
    idx.key.jobId === 1 &&
    Object.keys(idx.key).length === 1 &&
    !idx.partialFilterExpression
  );
}

async function verifyJobSendLockIndex(nativeDb) {
  const col = nativeDb.collection(COLLECTION_NAME);
  const indexes = await listCollectionIndexesSafe(col);
  if (indexes === null) {
    return {
      ok: false,
      exists: false,
      index: null,
      indexes: [],
      reason: `Collection '${COLLECTION_NAME}' does not exist yet.`
    };
  }
  const exactMatch = indexes.find(isExactJobSendLockIndex);
  if (exactMatch) {
    return { ok: true, exists: true, index: exactMatch, indexes, reason: '' };
  }
  const keyMatchWrongName = indexes.find(
    idx => idx && idx.unique === true && idx.key && idx.key.jobId === 1 && Object.keys(idx.key).length === 1 && !idx.partialFilterExpression
  );
  if (keyMatchWrongName) {
    return {
      ok: false,
      exists: true,
      index: keyMatchWrongName,
      indexes,
      reason: `Unique index on ${COLLECTION_NAME}.{ jobId: 1 } exists with unexpected name '${keyMatchWrongName.name}' (expected '${INDEX_NAME}').`
    };
  }
  return {
    ok: false,
    exists: false,
    index: null,
    indexes,
    reason: `Required unique index '${INDEX_NAME}' on ${COLLECTION_NAME}.{ jobId: 1 } is missing.`
  };
}

async function inspectLockRecords(col) {
  if (typeof col.countDocuments !== 'function') return null;
  const now = new Date();
  try {
    const [total, activeLocked, expiredLocked, ambiguous, accepted, free] = await Promise.all([
      col.countDocuments({}),
      col.countDocuments({ status: 'locked', leaseExpiresAt: { $gt: now } }),
      col.countDocuments({ status: 'locked', leaseExpiresAt: { $lte: now } }),
      col.countDocuments({ status: 'ambiguous' }),
      col.countDocuments({ status: 'accepted' }),
      col.countDocuments({ status: 'free' })
    ]);
    return { total, activeLocked, expiredLocked, ambiguous, accepted, free };
  } catch (err) {
    if (err && (err.code === 26 || /ns does not exist|NamespaceNotFound/i.test(err.message || ''))) {
      return { total: 0, activeLocked: 0, expiredLocked: 0, ambiguous: 0, accepted: 0, free: 0 };
    }
    throw err;
  }
}

async function ensureJobSendLockIndex(nativeDb, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const col = nativeDb.collection(COLLECTION_NAME);

  const report = {
    databaseName: nativeDb.databaseName || '',
    collection: COLLECTION_NAME,
    indexName: INDEX_NAME,
    dryRun,
    existingIndexes: [],
    lockSummary: null,
    duplicateJobIds: [],
    alreadyPresent: false,
    indexCreated: false,
    postCreateVerified: false,
    indexSkippedReason: ''
  };

  // Preflight 1: list existing indexes (read-only).
  const initialVerification = await verifyJobSendLockIndex(nativeDb);
  report.existingIndexes = (initialVerification.indexes || []).map(idx => ({
    name: idx.name,
    key: idx.key,
    unique: Boolean(idx.unique),
    ...(idx.partialFilterExpression ? { partialFilterExpression: idx.partialFilterExpression } : {})
  }));

  // Preflight 2: inspect lock state counts (read-only).
  report.lockSummary = await inspectLockRecords(col);

  // Preflight 3: detect duplicate jobId documents BEFORE attempting index creation.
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

  if (initialVerification.ok) {
    report.alreadyPresent = true;
    report.postCreateVerified = true;
    report.indexSkippedReason = `Unique index '${initialVerification.index.name}' already exists with exact definition.`;
    return report;
  }

  if (initialVerification.exists) {
    report.indexSkippedReason = initialVerification.reason;
    return report;
  }

  if (dryRun) {
    report.indexSkippedReason = `dry-run: would create unique index '${INDEX_NAME}' on ${COLLECTION_NAME}.{ jobId: 1 }.`;
    return report;
  }

  await col.createIndex(INDEX_KEY, INDEX_OPTIONS);
  report.indexCreated = true;

  // Verify exact index definition after creation.
  const postVerification = await verifyJobSendLockIndex(nativeDb);
  if (!postVerification.ok) {
    throw new Error(`POST_CREATE_INDEX_VERIFICATION_FAILED: ${postVerification.reason}`);
  }
  report.postCreateVerified = true;
  return report;
}

if (require.main === module) {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const isProdMode = args.has('--production');
  const allowProduction = args.has('--allow-production');

  // Never fall back between MongoDB URIs.
  let uri = '';
  if (isProdMode) {
    if (!allowProduction) {
      console.error('Error: Production migration requires both --production and --allow-production flags.');
      process.exit(1);
    }
    uri = (process.env.MONGODB_URI || '').trim();
    if (!uri) {
      console.error('Error: MONGODB_URI must be explicitly set for --production mode.');
      process.exit(1);
    }
  } else {
    uri = (process.env.JOBFLOW_MONGODB_TEST_URI || '').trim();
    if (!uri) {
      console.error('Error: Set JOBFLOW_MONGODB_TEST_URI for non-production runs (or pass --production --allow-production with MONGODB_URI).');
      process.exit(1);
    }
  }

  (async () => {
    const uriDbName = databaseNameFromUri(uri);
    if (isProdMode) {
      if (uriDbName !== PRODUCTION_DATABASE) {
        throw new Error(`Migration refused: --production requires exact database '${PRODUCTION_DATABASE}', got '${uriDbName}'.`);
      }
    } else {
      assertMigrationDatabase(uri);
    }

    configureJf144Dns();
    await mongoose.connect(uri, { autoIndex: false });
    try {
      const connectedDbName = mongoose.connection.db.databaseName;
      if (isProdMode && connectedDbName !== PRODUCTION_DATABASE) {
        throw new Error(`Migration refused: connected database '${connectedDbName}' is not '${PRODUCTION_DATABASE}'.`);
      }
      if (!isProdMode && connectedDbName.toLowerCase() === PRODUCTION_DATABASE) {
        throw new Error('Migration refused: Production database job_assistant is prohibited without explicit --production --allow-production flags.');
      }

      const report = await ensureJobSendLockIndex(mongoose.connection.db, { dryRun });
      console.log(JSON.stringify(report, null, 2));
      if (report.duplicateJobIds.length > 0) {
        process.exitCode = 2;
      } else if (!report.dryRun && !report.postCreateVerified) {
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
