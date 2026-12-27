require('dotenv').config();
const crypto = require('crypto');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
const { validateMongoUri } = require('./config/mongo-config');
const { resolveDuplicateFingerprints } = require('./migrations/resolve-duplicate-fingerprints');
const { verifyJobSendLockIndex: verifyJobSendLockIndexInDb } = require('./migrations/add-jobsendlock-index');
const {
  escapeRegex,
  parsePaginationParams,
  buildPaginationMeta,
  normalizeSort,
  matchesJobFilters,
  compareJobs
} = require('./pagination');

// const { MongoMemoryServer } = require('mongodb-memory-server');
const ROOT = __dirname;
const DATA_FILE = process.env.NODE_ENV === 'test' && process.env.JOBFLOW_TEST_DATA_FILE
  ? path.resolve(process.env.JOBFLOW_TEST_DATA_FILE) : path.resolve(ROOT, 'data.json');

let isMongoConnected = false;
let isDbInitialized = false;
let storageMode = null; // 'mongodb' | 'local' | null
let mongoConnectionError = null;
let migrationError = null;
let _jobSendLockIndexVerified = false;
let _initPromise = null;
let _initUri = null;

function logStructured(level, event, details = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    component: 'db',
    event,
    ...details
  };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

const JobSchema = new mongoose.Schema({
  jobId: { type: String, required: true, unique: true, index: true },
  createdAt: { type: Date, default: Date.now },
  source: { type: String, default: 'manual' },
  sourceUrl: { type: String, default: '' },
  originalSourceUrl: String,
  parsed: {
    title: String,
    company: String,
    location: String,
    experience: String,
    salary: String,
    email: String,
    url: String,
    linkedinUrl: String,
    skills: [String],
    requiredSkills: [String],
    preferredSkills: [String],
    details: mongoose.Schema.Types.Mixed,
    raw: String
  },
  ranking: { type: [mongoose.Schema.Types.Mixed], default: [] },
  rankingInputKey: String,
  recommendedProfileId: String,
  selectedProfileId: String,
  selectedResumeFile: String,
  recipient: String,
  emailDraft: {
    subject: String,
    body: String,
    coverLetter: String
  },
  pipeline: { type: mongoose.Schema.Types.Mixed, default: undefined },
  status: {
    type: String,
    enum: [
      'Needs review',
      'Saved',
      'Scheduled',
      'Sending',
      'Email sent',
      'Schedule failed',
      'Ambiguous',
      'Applied manually',
      'Interview',
      'Rejected',
      'Not relevant'
    ],
    default: 'Needs review',
    index: true
  },
  scheduledAt: { type: Date, default: null, index: true },
  scheduleReservationExpiresAt: { type: Date, default: null, index: true },
  schedulePreviousStatus: { type: String, default: '' },
  sentAt: { type: Date, default: null },
  messageId: { type: String, default: '' },
  failureReason: { type: String, default: '' },
  linkedinUrl: { type: String, default: '' },
  descriptionFingerprint: { type: String, default: '', index: true },
  sourcePlatform: { type: String, default: '' },
  extractedAt: { type: Date, default: null },
  fingerprint: { type: String, unique: true, sparse: true, index: true },
  isTelegramConfig: { type: Boolean, default: false },
  telegramOffset: { type: Number, default: 0 }
}, { timestamps: true, autoIndex: false });

const ApplicationSchema = new mongoose.Schema({
  appId: { type: String, required: true, unique: true },
  jobId: { type: String, required: true, index: true },
  company: String,
  title: String,
  recipient: String,
  profileId: String,
  status: { type: String, default: 'Email sent' },
  sentAt: { type: Date, default: Date.now },
  messageId: String
}, { timestamps: true, autoIndex: false });
JobSchema.index({ isTelegramConfig: 1, createdAt: -1, jobId: 1 });
JobSchema.index({ isTelegramConfig: 1, status: 1, createdAt: -1, jobId: 1 });
JobSchema.index({ isTelegramConfig: 1, 'parsed.company': 1, createdAt: -1, jobId: 1 });
JobSchema.index({ status: 1, scheduledAt: 1, jobId: 1 });
ApplicationSchema.index({ sentAt: -1, appId: 1 });
ApplicationSchema.index(
  { jobId: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: 'Email sent' }, name: 'uniq_application_job_sent' }
);

const EmailAttemptSchema = new mongoose.Schema({
  recordId: { type: String, required: true, unique: true, index: true, default: () => crypto.randomUUID() },
  attemptId: { type: String, required: true, index: true },
  jobId: { type: String, required: true, index: true },
  idempotencyKey: { type: String, required: true, index: true },
  recipient: { type: String, required: true },
  subject: String,
  status: {
    type: String,
    enum: ['in_flight', 'accepted_by_provider', 'confirmed_failure', 'ambiguous'],
    default: 'in_flight',
    index: true
  },
  startedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
  providerMessageId: { type: String, default: '' },
  providerResponse: { type: String, default: '' },
  eventId: { type: String, default: '', index: true },
  failureClass: { type: String, default: '' },
  error: { type: String, default: '' }
}, { timestamps: true, autoIndex: false });
EmailAttemptSchema.index({ idempotencyKey: 1, createdAt: -1 });
EmailAttemptSchema.index({ jobId: 1, startedAt: -1 });
EmailAttemptSchema.index({ attemptId: 1, createdAt: -1 });
EmailAttemptSchema.index(
  { idempotencyKey: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: 'in_flight' }, name: 'uniq_attempt_inflight_key' }
);

// JF-144: Dedicated mutable per-job send lock (compatible with append-only EmailAttempt history).
const JobSendLockSchema = new mongoose.Schema({
  jobId: { type: String, required: true, index: false },
  status: {
    type: String,
    enum: ['free', 'locked', 'ambiguous', 'accepted'],
    default: 'free',
    index: true
  },
  ownerId: { type: String, default: '' },
  eventId: { type: String, default: '' },
  attemptId: { type: String, default: '' },
  fencingToken: { type: Number, default: 0 },
  acquiredAt: { type: Date, default: null },
  leaseExpiresAt: { type: Date, default: null, index: true },
  releasedAt: { type: Date, default: null },
  lastOutcome: { type: String, default: '' },
  providerMessageId: { type: String, default: '' },
  lastError: { type: String, default: '' }
}, { timestamps: true, autoIndex: false });
JobSendLockSchema.index({ jobId: 1 }, { unique: true, name: 'uniq_jobsendlocks_jobId' });
JobSendLockSchema.index({ status: 1, leaseExpiresAt: 1 });

const ScheduledEventSchema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true, index: true },
  jobId: { type: String, required: true, index: true },
  scheduledAt: { type: Date, required: true, index: true },
  status: {
    type: String,
    enum: ['pending', 'claimed', 'processed', 'cancelled', 'ambiguous', 'failed'],
    default: 'pending',
    index: true
  },
  retryCount: { type: Number, default: 0 },
  payload: { type: mongoose.Schema.Types.Mixed, default: {} },
  lastError: { type: String, default: '' }
  ,claimedAt: { type: Date, default: null }
  ,leaseExpiresAt: { type: Date, default: null, index: true }
  ,claimedBy: { type: String, default: '' }
}, { timestamps: true, autoIndex: false });
ScheduledEventSchema.index({ status: 1, scheduledAt: 1 });
ScheduledEventSchema.index(
  { jobId: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['pending', 'claimed'] } }, name: 'uniq_active_scheduled_event_per_job' }
);

const ActivityLogSchema = new mongoose.Schema({
  logId: { type: String, required: true, unique: true, index: true },
  entityType: { type: String, required: true, index: true }, // 'job' | 'scheduled_event' | 'email_attempt' | 'application'
  entityId: { type: String, required: true, index: true },
  action: { type: String, required: true }, // 'created' | 'scheduled' | 'cancelled' | 'dispatched' | 'reconciled' | 'deleted'
  details: { type: mongoose.Schema.Types.Mixed, default: {} },
  performedBy: { type: String, default: 'system' }, // 'user' | 'scheduler' | 'watchdog'
  timestamp: { type: Date, default: Date.now, index: true }
}, { timestamps: true, autoIndex: false });
ActivityLogSchema.index({ entityId: 1, timestamp: -1 });

const SystemHealthSchema = new mongoose.Schema({
  component: { type: String, required: true, unique: true, index: true },
  lastHeartbeat: { type: Date, default: Date.now },
  metrics: { type: mongoose.Schema.Types.Mixed, default: {} },
  details: { type: String, default: '' }
}, { timestamps: true, autoIndex: false });

const CandidateProfileSchema = new mongoose.Schema({
  profileId: { type: String, required: true, unique: true, index: true },
  isCustom: Boolean,
  profileName: String,
  resumeFile: String,
  displayName: String,
  name: String,
  phone: String,
  email: String,
  linkedin: String,
  skills: [String],
  projectExperience: String,
  experienceSummary: String,
  checksum: String,
  sizeBytes: Number,
  uploadedAt: Date,
  previousVersions: { type: [mongoose.Schema.Types.Mixed], default: [] },
  verifiedAt: Date
}, { timestamps: true, autoIndex: false });

const MigrationSchema = new mongoose.Schema({
  version: { type: String, required: true, unique: true, index: true },
  name: { type: String, required: true },
  status: { type: String, enum: ['completed', 'failed'], required: true },
  appliedAt: { type: Date, default: Date.now },
  details: { type: mongoose.Schema.Types.Mixed, default: {} }
}, { timestamps: true, autoIndex: false });

const AuthSessionSchema = new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true, index: true },
  username: { type: String, required: true },
  csrfToken: { type: String, required: true },
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  createdAt: { type: Date, default: Date.now }
}, { timestamps: true, autoIndex: false });

const Job = mongoose.model('Job', JobSchema);
const Application = mongoose.model('Application', ApplicationSchema);
const EmailAttempt = mongoose.model('EmailAttempt', EmailAttemptSchema);
const JobSendLock = mongoose.model('JobSendLock', JobSendLockSchema);
const ScheduledEvent = mongoose.model('ScheduledEvent', ScheduledEventSchema);
const ActivityLog = mongoose.model('ActivityLog', ActivityLogSchema);
const SystemHealth = mongoose.model('SystemHealth', SystemHealthSchema);
const CandidateProfile = mongoose.model('CandidateProfile', CandidateProfileSchema);
const Migration = mongoose.model('Migration', MigrationSchema);
const AuthSession = mongoose.model('AuthSession', AuthSessionSchema);

// ── Local JSON File Helpers (Fallback for Development/Test Only) ──────────────

function assertDurableStorage() {
  const isProd = process.env.NODE_ENV === 'production';
  const hasMongoUri = Boolean((process.env.MONGODB_URI || '').trim());
  if ((isProd || hasMongoUri || storageMode === 'mongodb') && !isMongoConnected) {
    throw new Error('DURABLE_STORAGE_UNAVAILABLE: MongoDB Atlas connection required. Local JSON fallback is disabled.');
  }
  if (storageMode === 'mongodb') {
    throw new Error('DURABLE_STORAGE_UNAVAILABLE: Cannot switch from MongoDB to local storage during an active session.');
  }
}

function readLocalData() {
  assertDurableStorage();
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return {
      jobs: [],
      applications: [],
      emailAttempts: [],
      sendLocks: [],
      scheduledEvents: [],
      activityLogs: [],
      systemHealth: {},
      telegramOffset: 0
    };
  }
}

function writeLocalData(data) {
  assertDurableStorage();
  const tempPath = `${DATA_FILE}.tmp.${Date.now()}`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tempPath, DATA_FILE);
}

// ── Versioned MongoDB Migrations & Index Verification ────────────────────────

async function runMigrations(options = {}) {
  await Migration.createIndexes();

  const migrations = [
    {
      version: 'v1_email_attempt_lifecycle_and_record_id',
      name: 'Migrate EmailAttempt legacy unique indexes and backfill recordId',
      dependsOn: [],
      up: async () => {
        const attemptIndexes = await EmailAttempt.collection.indexes();
        const droppedLegacyIndexes = [];
        for (const index of attemptIndexes) {
          const isLegacyUniqueKey = index.unique && (index.name === 'idempotencyKey_1' || index.name === 'attemptId_1');
          if (isLegacyUniqueKey) {
            await EmailAttempt.collection.dropIndex(index.name);
            droppedLegacyIndexes.push(index.name);
          }
        }

        const legacyAttempts = await EmailAttempt.collection.find(
          { $or: [{ recordId: { $exists: false } }, { recordId: null }, { recordId: '' }] },
          { projection: { _id: 1 } }
        ).toArray();

        for (const legacy of legacyAttempts) {
          await EmailAttempt.collection.updateOne(
            { _id: legacy._id, $or: [{ recordId: { $exists: false } }, { recordId: null }, { recordId: '' }] },
            { $set: { recordId: crypto.randomUUID() } }
          );
        }
        return { droppedLegacyIndexes, backfilledCount: legacyAttempts.length };
      }
    },
    {
      version: 'v1_5_resolve_duplicate_job_fingerprints',
      name: 'Resolve genuine duplicate job fingerprints before enforcing unique sparse index',
      dependsOn: ['v1_email_attempt_lifecycle_and_record_id'],
      up: async () => {
        const drySummary = await resolveDuplicateFingerprints(mongoose.connection.db, { dryRun: true });
        if (drySummary.groupsFound === 0) {
          return { groupsFound: 0, resolvedGroups: 0, skipped: true, reason: 'No duplicate fingerprints found' };
        }

        const dbName = mongoose.connection.db.databaseName || '';
        const isTestDb = /_test$/i.test(dbName);
        const isExplicitlyAuthorized =
          options.allowDuplicateResolution === true ||
          process.env.JOBFLOW_ALLOW_DUPLICATE_RESOLUTION === 'true';

        if (!isTestDb && !isExplicitlyAuthorized) {
          throw new Error(
            `DUPLICATE_RESOLUTION_AUTHORIZATION_REQUIRED: Found ${drySummary.groupsFound} duplicate fingerprint group(s) in non-test database "${dbName}". ` +
            'Automatic duplicate archival is disabled to protect production data. Review Duplicate-Resolution-Report.md and set JOBFLOW_ALLOW_DUPLICATE_RESOLUTION=true to authorize resolution.'
          );
        }

        const result = await resolveDuplicateFingerprints(mongoose.connection.db);
        if (result.skippedDistinctGroups && result.skippedDistinctGroups.length > 0) {
          throw new Error(
            `DUPLICATE_RESOLUTION_MANUAL_REVIEW_REQUIRED: Found ${result.skippedDistinctGroups.length} distinct-content group(s) sharing a fingerprint: ` +
            result.skippedDistinctGroups.map(g => `${g.fingerprint} (${g.jobIds.join(',')})`).join('; ')
          );
        }
        return result;
      }
    },
    {
      version: 'v2_job_fingerprint_unique_sparse',
      name: 'Clean empty job fingerprints, verify uniqueness, and resolve legacy fingerprint_1 conflict',
      dependsOn: ['v1_5_resolve_duplicate_job_fingerprints'],
      up: async () => {
        const unsetResult = await Job.collection.updateMany(
          { $or: [{ fingerprint: '' }, { fingerprint: null }] },
          { $unset: { fingerprint: '' } }
        );

        const duplicates = await Job.collection.aggregate([
          { $match: { fingerprint: { $type: 'string', $ne: '' } } },
          { $group: { _id: '$fingerprint', count: { $sum: 1 }, jobIds: { $push: '$jobId' } } },
          { $match: { count: { $gt: 1 } } }
        ]).toArray();

        if (duplicates.length > 0) {
          throw new Error(
            `MIGRATION_DUPLICATE_FINGERPRINTS: Found ${duplicates.length} duplicate job fingerprint(s). Resolve duplicates before enforcing uniqueness: ${duplicates.map(d => `${d._id} (${d.jobIds.join(',')})`).join('; ')}`
          );
        }

        const jobIndexes = await Job.collection.indexes();
        const droppedConflictingIndexes = [];
        for (const idx of jobIndexes) {
          const isFingerprintIdx = idx.name === 'fingerprint_1' || (idx.key && idx.key.fingerprint === 1 && Object.keys(idx.key).length === 1);
          if (isFingerprintIdx && (!idx.unique || !idx.sparse)) {
            await Job.collection.dropIndex(idx.name);
            droppedConflictingIndexes.push(idx.name);
          }
        }

        await Job.createIndexes();
        return {
          unsetEmptyFingerprints: unsetResult.modifiedCount || 0,
          droppedConflictingIndexes
        };
      }
    }
  ];

  for (const m of migrations) {
    const existing = await Migration.findOne({ version: m.version }).lean();
    if (existing && existing.status === 'completed') {
      continue;
    }

    for (const depVersion of (m.dependsOn || [])) {
      const depRecord = await Migration.findOne({ version: depVersion, status: 'completed' }).lean();
      if (!depRecord) {
        throw new Error(`MIGRATION_DEPENDENCY_UNMET: Migration ${m.version} requires ${depVersion} to complete first.`);
      }
    }

    try {
      logStructured('info', 'migration_start', { version: m.version, name: m.name, dependsOn: m.dependsOn || [] });
      const details = await m.up();
      await Migration.findOneAndUpdate(
        { version: m.version },
        { version: m.version, name: m.name, status: 'completed', appliedAt: new Date(), details },
        { upsert: true, new: true }
      );
      logStructured('info', 'migration_complete', { version: m.version, details });
    } catch (err) {
      await Migration.findOneAndUpdate(
        { version: m.version },
        { version: m.version, name: m.name, status: 'failed', appliedAt: new Date(), details: { error: err.message } },
        { upsert: true, new: true }
      ).catch(() => {});
      logStructured('error', 'migration_failed', { version: m.version, error: err.message });
      throw err;
    }
  }
}

async function verifyAllModelIndexes() {
  await Promise.all([Job, Application, EmailAttempt, JobSendLock, ScheduledEvent, ActivityLog, SystemHealth, CandidateProfile, Migration, AuthSession].map(model => model.createIndexes()));

  const jobIndexes = await Job.collection.indexes();
  const fpIdx = jobIndexes.find(i => i.key && i.key.fingerprint === 1);
  if (!fpIdx || !fpIdx.unique || !fpIdx.sparse) {
    throw new Error('INDEX_VERIFICATION_FAILED: Job.fingerprint unique sparse index is missing or misconfigured.');
  }

  const attemptIndexes = await EmailAttempt.collection.indexes();
  const recordIdx = attemptIndexes.find(i => i.key && i.key.recordId === 1);
  if (!recordIdx || !recordIdx.unique) {
    throw new Error('INDEX_VERIFICATION_FAILED: EmailAttempt.recordId unique index is missing.');
  }
  const legacyUnique = attemptIndexes.find(i => i.unique && (i.name === 'attemptId_1' || i.name === 'idempotencyKey_1'));
  if (legacyUnique) {
    throw new Error(`INDEX_VERIFICATION_FAILED: Legacy unique index ${legacyUnique.name} still present on EmailAttempt.`);
  }
}

function sanitizeErrorMessage(message = '') {
  return String(message || '').replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[redacted-mongodb-uri]');
}

function safeDbErrorDetails(phase, err) {
  const details = {
    phase,
    errorName: err?.name || 'Error',
    error: sanitizeErrorMessage(err?.message)
  };
  if (err?.code !== undefined && err?.code !== null && err?.code !== '') {
    details.errorCode = err.code;
  } else if (err?.codeName) {
    details.errorCode = err.codeName;
  }
  return details;
}

// ── Connect to MongoDB Atlas with single-flight initialization ───────────────

async function initDatabase(options = {}) {
  const isWarmDisconnected =
    storageMode === 'mongodb' &&
    isDbInitialized &&
    mongoose.connection.readyState !== 1;

  if (isWarmDisconnected) {
    logStructured('warn', 'db_warm_disconnected', {
      phase: 'connection',
      readyState: mongoose.connection.readyState
    });
    isMongoConnected = false;
    isDbInitialized = false;
    _jobSendLockIndexVerified = false;
    _initPromise = null;
  }

  if (_initPromise && !options.forceReinit && !isWarmDisconnected) {
    return _initPromise;
  }

  const initTask = (async () => {
    const uri = (process.env.MONGODB_URI || '').trim();
    const isProd = process.env.NODE_ENV === 'production';

    if (!uri) {
      if (isProd) {
        const err = new Error('MONGODB_URI_REQUIRED: MONGODB_URI must be configured in production.');
        err.dbPhase = 'configuration';
        mongoConnectionError = sanitizeErrorMessage(err.message);
        isMongoConnected = false;
        isDbInitialized = false;
        logStructured('error', 'db_init_failed', safeDbErrorDetails('configuration', err));
        throw err;
      }
      storageMode = 'local';
      isMongoConnected = false;
      isDbInitialized = true;
      mongoConnectionError = null;
      migrationError = null;
      logStructured('info', 'db_init_local', { storageMode: 'local', message: 'MONGODB_URI not provided; using atomic local data.json store.' });
      return { mode: 'local', connected: false, initialized: true };
    }

    // Phase 1: Connection
    try {
      validateMongoUri(uri);
      if (mongoose.connection.readyState !== 1 || _initUri !== uri) {
        if (mongoose.connection.readyState !== 0 && _initUri !== uri) {
          await mongoose.disconnect();
        }
        logStructured('info', 'db_connecting', { phase: 'connection' });
        await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000, connectTimeoutMS: 15000, autoIndex: false });
      }
      isMongoConnected = true;
      _initUri = uri;
      mongoConnectionError = null;
    } catch (err) {
      err.dbPhase = err.dbPhase || 'connection';
      isMongoConnected = false;
      isDbInitialized = false;
      mongoConnectionError = sanitizeErrorMessage(err.message);
      logStructured('error', 'db_connection_failed', safeDbErrorDetails(err.dbPhase, err));
      throw err;
    }

    // Phase 2 & 3: Explicit Migrations & Index Verification
    // Separated from normal serverless cold-start connectivity so index conflicts
    // (such as uniq_application_job_sent) never block login or normal app startup.
    const shouldRunMigrations = Boolean(options.runMigrations) || process.env.DB_AUTO_MIGRATE === 'true';
    if (shouldRunMigrations) {
      try {
        await runMigrations(options);
        migrationError = null;
      } catch (err) {
        err.dbPhase = 'migration';
        isDbInitialized = false;
        migrationError = sanitizeErrorMessage(err.message);
        logStructured('error', 'db_migration_failed', safeDbErrorDetails('migration', err));
        throw err;
      }

      try {
        await verifyAllModelIndexes();
      } catch (err) {
        err.dbPhase = 'index_verification';
        isDbInitialized = false;
        migrationError = sanitizeErrorMessage(err.message);
        logStructured('error', 'db_index_verification_failed', safeDbErrorDetails('index_verification', err));
        throw err;
      }
    }

    storageMode = 'mongodb';
    isDbInitialized = true;
    logStructured('info', 'db_init_success', {
      storageMode: 'mongodb',
      migrationsSkipped: !shouldRunMigrations
    });

    // Optional one-time local data.json import when MongoDB is empty in dev
    if (!process.env.JOBFLOW_MONGODB_TEST_URI && process.env.NODE_ENV !== 'test') {
      const jobCount = await Job.countDocuments();
      if (jobCount === 0 && fs.existsSync(DATA_FILE)) {
        let local = { jobs: [] };
        try { local = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch {}
        if (local.jobs && local.jobs.length > 0) {
          logStructured('info', 'local_import_start', { count: local.jobs.length });
          for (const j of local.jobs) {
            const doc = {
              jobId: j.id,
              createdAt: j.createdAt ? new Date(j.createdAt) : new Date(),
              source: j.source || 'manual',
              sourceUrl: j.sourceUrl || '',
              parsed: j.parsed || {},
              ranking: j.ranking || [],
              selectedProfileId: j.selectedProfileId || 'fullstack',
              selectedResumeFile: j.selectedResumeFile || 'Lokesh_Khankari.pdf',
              recipient: j.recipient || j.parsed?.email || '',
              emailDraft: j.emailDraft || {},
              status: j.status || 'Needs review',
              scheduledAt: j.scheduledAt ? new Date(j.scheduledAt) : null,
              sentAt: j.sentAt ? new Date(j.sentAt) : null,
              messageId: j.messageId || ''
            };
            if (j.fingerprint && j.fingerprint.replace(/\|/g, '').trim().length > 5) {
              doc.fingerprint = j.fingerprint;
            }
            await Job.create(doc).catch(() => {});
          }
          logStructured('info', 'local_import_complete', { count: local.jobs.length });
        }
      }
    }

    return { mode: 'mongodb', connected: true, initialized: true };
  })();

  _initPromise = initTask;
  initTask.catch(() => {
    if (_initPromise === initTask) {
      _initPromise = null;
    }
  });

  return initTask;
}

function resetDatabaseStateForTests() {
  isMongoConnected = false;
  isDbInitialized = false;
  storageMode = null;
  mongoConnectionError = null;
  migrationError = null;
  _initPromise = null;
  _initUri = null;
}

// IST display helper (server-side, used when returning jobs)
function toISTDisplay(date) {
  if (!date) return '';
  return new Date(date).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true
  });
}

function withISTFields(j) {
  return {
    ...j,
    scheduledAtIST: j.scheduledAt ? toISTDisplay(j.scheduledAt) : '',
    sentAtIST: j.sentAt ? toISTDisplay(j.sentAt) : ''
  };
}

// ── Unified Database Access Layer ────────────────────────────────────────────

const db = {
  Job,
  Application,
  EmailAttempt,
  JobSendLock,
  ScheduledEvent,
  ActivityLog,
  SystemHealth,
  Migration,
  isConnected: () => isMongoConnected,
  isInitialized: () => isDbInitialized,
  getStorageMode: () => storageMode,
  getConnectionError: () => mongoConnectionError,
  getMigrationError: () => migrationError,
  assertDurableStorage,

  async getAllJobs() {
    if (isMongoConnected) {
      const list = await Job.find().sort({ createdAt: -1 }).lean();
      return list.map(j => withISTFields({ ...j, id: j.jobId }));
    }
    return readLocalData().jobs.map(withISTFields);
  },

  async getJobById(id) {
    if (isMongoConnected) {
      const j = await Job.findOne({ jobId: id }).lean();
      return j ? withISTFields({ ...j, id: j.jobId }) : null;
    }
    const j = readLocalData().jobs.find(j => j.id === id) || null;
    return j ? withISTFields(j) : null;
  },

  async saveJob(jobData) {
    const cleanData = { ...jobData, jobId: jobData.id || jobData.jobId };
    // Pipeline changes use their own revision checked update.
    delete cleanData.pipeline;
    if (!cleanData.fingerprint || String(cleanData.fingerprint).replace(/\|/g, '').trim().length <= 5) {
      delete cleanData.fingerprint;
    }
    if (isMongoConnected) {
      const doc = await Job.findOneAndUpdate(
        { jobId: cleanData.jobId },
        cleanData,
        { upsert: true, new: true, setDefaultsOnInsert: true }
      ).lean();
      return withISTFields({ ...doc, id: doc.jobId });
    }

    const local = readLocalData();
    const idx = local.jobs.findIndex(j => j.id === cleanData.id || j.jobId === cleanData.jobId);
    if (idx >= 0) {
      local.jobs[idx] = { ...local.jobs[idx], ...cleanData };
    } else {
      local.jobs.unshift(cleanData);
    }
    writeLocalData(local);
    return withISTFields(idx >= 0 ? local.jobs[idx] : cleanData);
  },

  async updateJobPipeline(id, pipeline, revision) {
    if (isMongoConnected) {
      const revisionFilter = revision === 0
        ? { $or: [{ 'pipeline.revision': 0 }, { 'pipeline.revision': { $exists: false } }] }
        : { 'pipeline.revision': revision };
      const doc = await Job.findOneAndUpdate({ jobId: id, ...revisionFilter }, { $set: { pipeline } }, { new: true }).lean();
      return doc ? withISTFields({ ...doc, id: doc.jobId }) : null;
    }
    const local = readLocalData();
    const job = local.jobs.find(j => j.id === id || j.jobId === id);
    if (!job || (job.pipeline?.revision || 0) !== revision) return null;
    job.pipeline = pipeline;
    writeLocalData(local);
    return withISTFields(job);
  },

  async updateJobRankingIfCurrent(snapshot, ranking, rankingInputKey) {
    const recommendedProfileId = ranking[0]?.id || '';
    if (isMongoConnected) {
      const filter = { jobId: snapshot.id, parsed: snapshot.parsed ?? null, rankingInputKey: snapshot.rankingInputKey ?? null,
        updatedAt: snapshot.updatedAt ?? { $exists: false } };
      const result = await Job.collection.updateOne(filter, { $set: { ranking, rankingInputKey, recommendedProfileId, updatedAt: new Date() } });
      return result.matchedCount === 1;
    }
    const local = readLocalData();
    const job = local.jobs.find(j => j.id === snapshot.id || j.jobId === snapshot.id);
    if (!job || JSON.stringify(job.parsed ?? null) !== JSON.stringify(snapshot.parsed ?? null) ||
        (job.rankingInputKey ?? null) !== (snapshot.rankingInputKey ?? null)) return false;
    Object.assign(job, { ranking, rankingInputKey, recommendedProfileId });
    writeLocalData(local);
    return true;
  },

  async insertJobIfFingerprintFree(jobData) {
    const cleanData = { ...jobData, jobId: jobData.id || jobData.jobId };
    const hasMeaningfulFp = cleanData.fingerprint && String(cleanData.fingerprint).replace(/\|/g, '').trim().length > 5;
    if (!hasMeaningfulFp) {
      delete cleanData.fingerprint;
    }

    if (isMongoConnected) {
      try {
        const doc = await Job.create(cleanData);
        return { job: withISTFields({ ...doc.toObject(), id: doc.jobId }), duplicate: false };
      } catch (err) {
        if (err.code !== 11000 || !hasMeaningfulFp) throw err;
        const existing = await this.findExistingJob(cleanData.fingerprint);
        if (existing) return { job: existing, duplicate: true };
        throw err;
      }
    }
    const local = readLocalData();
    if (hasMeaningfulFp) {
      const existing = local.jobs.find(j => j.fingerprint && j.fingerprint === cleanData.fingerprint);
      if (existing) return { job: existing, duplicate: true };
    }
    local.jobs.unshift(cleanData);
    writeLocalData(local);
    return { job: withISTFields(cleanData), duplicate: false };
  },

  async findExistingJob(fingerprint) {
    if (!fingerprint || fingerprint.replace(/\|/g, '').length <= 5) return null;
    if (isMongoConnected) {
      const existing = await Job.findOne({ fingerprint }).lean();
      return existing ? { ...existing, id: existing.jobId } : null;
    }
    return readLocalData().jobs.find(j => j.fingerprint === fingerprint) || null;
  },

  async getAllApplications() {
    if (isMongoConnected) {
      return await Application.find().sort({ sentAt: -1 }).lean();
    }
    return readLocalData().applications;
  },

  async getCandidateProfiles() {
    if (isMongoConnected) return CandidateProfile.find().lean();
    return Object.values(readLocalData().candidateProfiles || {});
  },

  async saveCandidateProfile(profile) {
    if (isMongoConnected) {
      return CandidateProfile.findOneAndUpdate({ profileId: profile.profileId }, { $set: profile }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
    }
    const local = readLocalData();
    local.candidateProfiles = local.candidateProfiles || {};
    local.candidateProfiles[profile.profileId] = { ...profile, updatedAt: new Date().toISOString() };
    writeLocalData(local);
    return local.candidateProfiles[profile.profileId];
  },

  async deleteCandidateProfile(profileId) {
    if (isMongoConnected) {
      return CandidateProfile.deleteOne({ profileId });
    }
    const local = readLocalData();
    if (local.candidateProfiles && Object.prototype.hasOwnProperty.call(local.candidateProfiles, profileId)) {
      delete local.candidateProfiles[profileId];
      writeLocalData(local);
      return { deletedCount: 1 };
    }
    return { deletedCount: 0 };
  },

  async createAuthSession({ tokenHash, username, csrfToken, expiresAt }) {
    const expDate = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
    if (isMongoConnected) {
      return AuthSession.create({ tokenHash, username, csrfToken, expiresAt: expDate });
    }
    const local = readLocalData();
    local.authSessions = local.authSessions || {};
    local.authSessions[tokenHash] = {
      tokenHash,
      username,
      csrfToken,
      expiresAt: expDate.toISOString(),
      createdAt: new Date().toISOString()
    };
    writeLocalData(local);
    return local.authSessions[tokenHash];
  },

  async getAuthSessionByHash(tokenHash) {
    if (!tokenHash) return null;
    if (isMongoConnected) {
      const session = await AuthSession.findOne({ tokenHash, expiresAt: { $gt: new Date() } }).lean();
      return session || null;
    }
    const local = readLocalData();
    const session = local.authSessions?.[tokenHash];
    if (!session) return null;
    if (new Date(session.expiresAt) <= new Date()) {
      delete local.authSessions[tokenHash];
      writeLocalData(local);
      return null;
    }
    return session;
  },

  async deleteAuthSessionByHash(tokenHash) {
    if (!tokenHash) return;
    if (isMongoConnected) {
      await AuthSession.deleteOne({ tokenHash });
      return;
    }
    const local = readLocalData();
    if (local.authSessions && Object.prototype.hasOwnProperty.call(local.authSessions, tokenHash)) {
      delete local.authSessions[tokenHash];
      writeLocalData(local);
    }
  },

  async addApplication(appData) {
    const status = appData.status || 'Email sent';
    if (isMongoConnected) {
      // Idempotent upsert keyed on (jobId, status) backed by partial unique index
      // uniq_application_job_sent for status='Email sent'. Handles E11000 safely.
      try {
        return await Application.findOneAndUpdate(
          { jobId: appData.jobId, status },
          { $setOnInsert: { ...appData, status } },
          { upsert: true, new: true }
        ).lean();
      } catch (err) {
        if (err && err.code === 11000) {
          const existing = await Application.findOne({ jobId: appData.jobId, status }).lean();
          if (existing) return existing;
        }
        throw err;
      }
    }
    const local = readLocalData();
    const existing = local.applications.find(
      a => a.jobId === appData.jobId && (a.status || 'Email sent') === status
    );
    if (existing) return existing;
    local.applications.unshift({ ...appData, status });
    writeLocalData(local);
    return { ...appData, status };
  },

  async claimJobForSchedule(jobId, updateFields = {}, reservationMs = 2 * 60 * 1000) {
    const reservationExpiresAt = new Date(Date.now() + reservationMs);
    const previousStatus = updateFields.schedulePreviousStatus || 'Saved';
    if (isMongoConnected) {
      const doc = await Job.findOneAndUpdate(
        { jobId, status: { $nin: ['Scheduled', 'Sending', 'Email sent', 'Ambiguous'] } },
        {
          $set: {
            ...updateFields,
            status: 'Scheduled',
            failureReason: '',
            schedulePreviousStatus: previousStatus,
            scheduleReservationExpiresAt: reservationExpiresAt
          }
        },
        { new: true }
      ).lean();
      return doc ? withISTFields({ ...doc, id: doc.jobId }) : null;
    }
    const local = readLocalData();
    const job = (local.jobs || []).find(j => (j.id === jobId || j.jobId === jobId));
    if (!job || ['Scheduled', 'Sending', 'Email sent', 'Ambiguous'].includes(job.status)) return null;
    Object.assign(job, updateFields, {
      status: 'Scheduled',
      failureReason: '',
      schedulePreviousStatus: previousStatus,
      scheduleReservationExpiresAt: reservationExpiresAt.toISOString()
    });
    writeLocalData(local);
    return withISTFields(job);
  },

  async confirmScheduleReservation(jobId) {
    if (isMongoConnected) {
      await Job.updateOne(
        { jobId },
        { $set: { scheduleReservationExpiresAt: null, schedulePreviousStatus: '' } }
      );
      return;
    }
    const local = readLocalData();
    const job = (local.jobs || []).find(j => (j.id === jobId || j.jobId === jobId));
    if (job) {
      job.scheduleReservationExpiresAt = null;
      job.schedulePreviousStatus = '';
      writeLocalData(local);
    }
  },

  async claimJobForSend(jobId) {
    if (isMongoConnected) {
      const doc = await Job.findOneAndUpdate(
        { jobId, status: { $nin: ['Sending', 'Email sent', 'Ambiguous'] } },
        { $set: { status: 'Sending' } },
        { new: true }
      ).lean();
      return doc ? withISTFields({ ...doc, id: doc.jobId }) : null;
    }
    const local = readLocalData();
    const job = (local.jobs || []).find(j => (j.id === jobId || j.jobId === jobId));
    if (!job || ['Sending', 'Email sent', 'Ambiguous'].includes(job.status)) return null;
    job.status = 'Sending';
    writeLocalData(local);
    return withISTFields(job);
  },

  async getScheduledJobs() {
    if (isMongoConnected) {
      const list = await Job.find({ status: 'Scheduled' }).sort({ scheduledAt: 1, jobId: 1 }).lean();
      return list.map(j => withISTFields({ ...j, id: j.jobId }));
    }
    return readLocalData().jobs.filter(j => j.status === 'Scheduled').map(withISTFields);
  },

  async queryJobsPaginated(query = {}) {
    const { page, limit } = parsePaginationParams(query);
    const filters = {
      search: String(query.search || '').trim(),
      recommendation: String(query.recommendation || 'all').trim(),
      profile: String(query.profile || 'all').trim(),
      location: String(query.location || 'all').trim(),
      experience: String(query.experience || 'all').trim(),
      status: String(query.status || 'all').trim(),
      stage: String(query.stage || 'all').trim()
    };
    const sortMode = normalizeSort(query.sort);

    if (isMongoConnected) {
      const mongoFilter = { isTelegramConfig: { $ne: true } };
      const andClauses = [];

      if (filters.search) {
        const rx = new RegExp(escapeRegex(filters.search), 'i');
        andClauses.push({ $or: [{ 'parsed.title': rx }, { 'parsed.company': rx }, { 'parsed.location': rx }] });
      }
      if (filters.status && filters.status !== 'all') {
        mongoFilter.status = filters.status;
      }
      if (filters.location && filters.location !== 'all') {
        mongoFilter['parsed.location'] = new RegExp(escapeRegex(filters.location), 'i');
      }
      if (filters.experience && filters.experience !== 'all') {
        mongoFilter['parsed.experience'] = new RegExp(escapeRegex(filters.experience), 'i');
      }
      if (filters.recommendation && filters.recommendation !== 'all') {
        mongoFilter['ranking.0.recommendation'] = filters.recommendation;
      }
      if (filters.profile && filters.profile !== 'all') {
        const exactSkill = new RegExp(`^${escapeRegex(filters.profile)}$`, 'i');
        andClauses.push({
          $or: [
            { selectedProfileId: filters.profile },
            { recommendedProfileId: filters.profile },
            { 'parsed.skills': exactSkill }
          ]
        });
      }
      if (filters.stage && filters.stage !== 'all') {
        if (filters.stage === 'Offer') {
          mongoFilter['pipeline.stage'] = 'Offer';
        } else if (filters.stage === 'Interview') {
          mongoFilter['pipeline.stage'] = 'Interview';
        } else if (filters.stage === 'Rejected') {
          mongoFilter['pipeline.stage'] = { $in: ['Rejected', 'Withdrawn'] };
        } else if (filters.stage === 'Email sent') {
          andClauses.push({ $or: [{ status: 'Email sent' }, { sentAt: { $ne: null } }, { 'pipeline.stage': { $in: ['Applied', 'Follow-up Due'] } }] });
        } else if (filters.stage === 'Scheduled') {
          mongoFilter.status = 'Scheduled';
        } else if (filters.stage === 'Saved') {
          andClauses.push({ $or: [{ status: 'Saved' }, { 'pipeline.stage': { $in: ['Shortlisted', 'Ready to Apply'] } }] });
        }
      }
      if (andClauses.length) mongoFilter.$and = andClauses;

      const sortSpec = sortMode === 'score'
        ? { 'ranking.0.score': -1, createdAt: -1, jobId: 1 }
        : sortMode === 'company'
        ? { 'parsed.company': 1, createdAt: -1, jobId: 1 }
        : { createdAt: -1, jobId: 1 };

      const total = await Job.countDocuments(mongoFilter);
      const meta = buildPaginationMeta({ page, limit, total });
      const docs = await Job.find(mongoFilter).sort(sortSpec).skip(meta.skip).limit(meta.limit).lean();
      return {
        items: docs.map(j => withISTFields({ ...j, id: j.jobId })),
        pagination: {
          page: meta.page, limit: meta.limit, total: meta.total,
          totalPages: meta.totalPages, hasPrev: meta.hasPrev, hasNext: meta.hasNext,
          from: meta.from, to: meta.to
        }
      };
    }

    const all = readLocalData().jobs || [];
    const filtered = all.filter(j => matchesJobFilters(j, filters)).sort(compareJobs(sortMode));
    const meta = buildPaginationMeta({ page, limit, total: filtered.length });
    return {
      items: filtered.slice(meta.skip, meta.skip + meta.limit).map(withISTFields),
      pagination: {
        page: meta.page, limit: meta.limit, total: meta.total,
        totalPages: meta.totalPages, hasPrev: meta.hasPrev, hasNext: meta.hasNext,
        from: meta.from, to: meta.to
      }
    };
  },

  async queryScheduledJobsPaginated(query = {}) {
    const { page, limit } = parsePaginationParams(query);
    const search = String(query.search || '').trim();
    const sortDir = String(query.sort || 'soonest').toLowerCase() === 'latest' ? -1 : 1;

    if (isMongoConnected) {
      const mongoFilter = { status: 'Scheduled' };
      if (search) {
        const rx = new RegExp(escapeRegex(search), 'i');
        mongoFilter.$or = [{ 'parsed.title': rx }, { 'parsed.company': rx }, { recipient: rx }];
      }
      const total = await Job.countDocuments(mongoFilter);
      const meta = buildPaginationMeta({ page, limit, total });
      const docs = await Job.find(mongoFilter).sort({ scheduledAt: sortDir, jobId: 1 }).skip(meta.skip).limit(meta.limit).lean();
      return {
        items: docs.map(j => withISTFields({ ...j, id: j.jobId })),
        pagination: {
          page: meta.page, limit: meta.limit, total: meta.total,
          totalPages: meta.totalPages, hasPrev: meta.hasPrev, hasNext: meta.hasNext,
          from: meta.from, to: meta.to
        }
      };
    }

    let list = (readLocalData().jobs || []).filter(j => j.status === 'Scheduled');
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(j => `${j.parsed?.title || ''} ${j.parsed?.company || ''} ${j.recipient || ''}`.toLowerCase().includes(q));
    }
    list.sort((a, b) => {
      const diff = (new Date(a.scheduledAt || 0).getTime() - new Date(b.scheduledAt || 0).getTime()) * sortDir;
      return diff !== 0 ? diff : String(a.id || a.jobId || '').localeCompare(String(b.id || b.jobId || ''));
    });
    const meta = buildPaginationMeta({ page, limit, total: list.length });
    return {
      items: list.slice(meta.skip, meta.skip + meta.limit).map(withISTFields),
      pagination: {
        page: meta.page, limit: meta.limit, total: meta.total,
        totalPages: meta.totalPages, hasPrev: meta.hasPrev, hasNext: meta.hasNext,
        from: meta.from, to: meta.to
      }
    };
  },

  async queryApplicationsPaginated(query = {}) {
    const { page, limit } = parsePaginationParams(query);
    const search = String(query.search || '').trim();
    const profile = String(query.profile || 'all').trim();
    const sortDir = String(query.sort || 'latest').toLowerCase() === 'company' ? 'company' : 'latest';

    if (isMongoConnected) {
      const mongoFilter = {};
      if (search) {
        const rx = new RegExp(escapeRegex(search), 'i');
        mongoFilter.$or = [{ title: rx }, { company: rx }, { recipient: rx }];
      }
      if (profile && profile !== 'all') {
        mongoFilter.profileId = profile;
      }
      const sortSpec = sortDir === 'company' ? { company: 1, sentAt: -1, appId: 1 } : { sentAt: -1, appId: 1 };
      const total = await Application.countDocuments(mongoFilter);
      const meta = buildPaginationMeta({ page, limit, total });
      const docs = await Application.find(mongoFilter).sort(sortSpec).skip(meta.skip).limit(meta.limit).lean();
      return {
        items: docs,
        pagination: {
          page: meta.page, limit: meta.limit, total: meta.total,
          totalPages: meta.totalPages, hasPrev: meta.hasPrev, hasNext: meta.hasNext,
          from: meta.from, to: meta.to
        }
      };
    }

    let list = [...(readLocalData().applications || [])];
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(a => `${a.title || ''} ${a.company || ''} ${a.recipient || ''}`.toLowerCase().includes(q));
    }
    if (profile && profile !== 'all') {
      list = list.filter(a => a.profileId === profile);
    }
    list.sort((a, b) => {
      let diff = 0;
      if (sortDir === 'company') diff = String(a.company || '').localeCompare(String(b.company || ''), undefined, { sensitivity: 'base' });
      else diff = new Date(b.sentAt || 0).getTime() - new Date(a.sentAt || 0).getTime();
      return diff !== 0 ? diff : String(a.appId || '').localeCompare(String(b.appId || ''));
    });
    const meta = buildPaginationMeta({ page, limit, total: list.length });
    return {
      items: list.slice(meta.skip, meta.skip + meta.limit),
      pagination: {
        page: meta.page, limit: meta.limit, total: meta.total,
        totalPages: meta.totalPages, hasPrev: meta.hasPrev, hasNext: meta.hasNext,
        from: meta.from, to: meta.to
      }
    };
  },

  async getDueScheduledJobs() {
    const now = new Date();
    if (isMongoConnected) {
      const list = await Job.find({ status: 'Scheduled', scheduledAt: { $lte: now } }).lean();
      return list.map(j => withISTFields({ ...j, id: j.jobId }));
    }
    return readLocalData().jobs.filter(
      j => j.status === 'Scheduled' && j.scheduledAt && new Date(j.scheduledAt) <= now
    ).map(withISTFields);
  },

  // Atomic claim to prevent duplicate sends across concurrent workers or triggers
  async claimDueScheduledJob(id) {
    if (isMongoConnected) {
      const doc = await Job.findOneAndUpdate(
        { jobId: id, status: 'Scheduled' },
        { status: 'Sending' },
        { new: true }
      ).lean();
      return doc ? withISTFields({ ...doc, id: doc.jobId }) : null;
    }
    const local = readLocalData();
    const job = local.jobs.find(j => (j.id === id || j.jobId === id) && j.status === 'Scheduled');
    if (!job) return null;
    job.status = 'Sending';
    writeLocalData(local);
    return withISTFields(job);
  },

  async getTelegramOffset() {
    if (isMongoConnected) {
      const conf = await Job.findOne({ isTelegramConfig: true }).lean();
      return conf ? conf.telegramOffset : 0;
    }
    return Number(readLocalData().telegramOffset || 0);
  },

  async setTelegramOffset(offset) {
    if (isMongoConnected) {
      await Job.findOneAndUpdate(
        { isTelegramConfig: true },
        { telegramOffset: offset, isTelegramConfig: true },
        { upsert: true }
      );
    } else {
      const local = readLocalData();
      local.telegramOffset = offset;
      writeLocalData(local);
    }
  },

  async deleteJob(id) {
    if (isMongoConnected) {
      const query = mongoose.Types.ObjectId.isValid(id)
        ? { $or: [{ jobId: id }, { _id: id }] }
        : { jobId: id };
      const job = await Job.findOne(query).lean();
      if (!job) return false;
      if (job.status === 'Email sent' || job.sentAt) {
        throw new Error('Sent applications cannot be deleted from the job pipeline.');
      }
      const res = await Job.findOneAndDelete(query).lean();
      return !!res;
    }
    const local = readLocalData();
    const job = local.jobs.find(j => j.id === id || j.jobId === id);
    if (!job) return false;
    if (job.status === 'Email sent' || job.sentAt) {
      throw new Error('Sent applications cannot be deleted from the job pipeline.');
    }
    local.jobs = local.jobs.filter(j => j.id !== id && j.jobId !== id);
    writeLocalData(local);
    return true;
  },

  // ── Durable Email Attempts (Outbox / Idempotency Pattern) ───────────────────
  async createEmailAttempt(data) {
    if (isMongoConnected) {
      return await EmailAttempt.create(data);
    }
    const local = readLocalData();
    local.emailAttempts = local.emailAttempts || [];
    const exists = local.emailAttempts.find(a => a.idempotencyKey === data.idempotencyKey);
    if (exists) {
      const err = new Error(`E11000 duplicate key error: idempotencyKey ${data.idempotencyKey} already exists`);
      err.code = 11000;
      throw err;
    }
    local.emailAttempts.push(data);
    writeLocalData(local);
    return data;
  },

  async findEmailAttempt(idempotencyKey) {
    if (isMongoConnected) {
      return await EmailAttempt.findOne({ idempotencyKey }).sort({ createdAt: -1, _id: -1 }).lean();
    }
    const local = readLocalData();
    return (local.emailAttempts || []).filter(a => a.idempotencyKey === idempotencyKey).reverse()
      .sort((a,b) => new Date(b.createdAt || b.startedAt)-new Date(a.createdAt || a.startedAt))[0] || null;
  },

  async completeEmailAttempt(idempotencyKey, updateData) {
    const prior = await this.findEmailAttempt(idempotencyKey);
    if (!prior) return null;
    return this.appendEmailAttemptOutcome({ ...prior, ...updateData, recordId: crypto.randomUUID(), completedAt: new Date() });
  },

  async appendEmailAttemptOutcome(data) {
    const { _id, __v, createdAt, updatedAt, ...fields } = data;
    const record = { ...fields, recordId: crypto.randomUUID(), createdAt: new Date() };
    if (isMongoConnected) return EmailAttempt.create(record);
    const local = readLocalData();
    local.emailAttempts = local.emailAttempts || [];
    if (local.emailAttempts.some(a => a.recordId === record.recordId)) {
      const err = new Error('Duplicate attempt record ID'); err.code = 11000; throw err;
    }
    if (record.status === 'in_flight') {
      if (local.emailAttempts.some(a => a.idempotencyKey === record.idempotencyKey && a.status === 'in_flight')) {
        const err = new Error(`E11000 duplicate key error: in_flight attempt already exists for ${record.idempotencyKey}`);
        err.code = 11000;
        throw err;
      }
      if (record.jobId) {
        const latestByAttempt = new Map();
        const sortedForJob = local.emailAttempts
          .filter(a => a.jobId === record.jobId)
          .sort((a, b) => new Date(a.createdAt || a.startedAt || 0) - new Date(b.createdAt || b.startedAt || 0));
        for (const row of sortedForJob) {
          latestByAttempt.set(row.attemptId || row.recordId || row.idempotencyKey, row);
        }
        const hasActiveInFlight = Array.from(latestByAttempt.values()).some(
          a => a.status === 'in_flight' && a.attemptId !== record.attemptId
        );
        if (hasActiveInFlight) {
          const err = new Error(`E11000 duplicate key error: active in_flight attempt already exists for job ${record.jobId}`);
          err.code = 11000;
          throw err;
        }
      }
    }
    local.emailAttempts.push(record); writeLocalData(local); return record;
  },

  async finishEmailAttempt(attemptId, outcome) {
    const attempt = await this.findLatestAttempt(attemptId);
    if (!attempt) return null;
    if (attempt.status !== 'in_flight') return null;
    try {
      return await this.appendEmailAttemptOutcome({
        ...attempt,
        ...outcome,
        recordId: crypto.randomUUID(),
        completedAt: new Date()
      });
    } catch (err) {
      if (err && err.code === 11000) {
        const rechecked = await this.findLatestAttempt(attemptId);
        if (rechecked && rechecked.status !== 'in_flight') return null;
      }
      throw err;
    }
  },

  async findLatestAttempt(attemptId) {
    if (isMongoConnected) return EmailAttempt.findOne({ attemptId }).sort({ createdAt: -1, _id: -1 }).lean();
    return (readLocalData().emailAttempts || []).filter(a => a.attemptId === attemptId).reverse().sort((a,b) => new Date(b.createdAt || b.completedAt || b.startedAt)-new Date(a.createdAt || a.completedAt || a.startedAt))[0] || null;
  },

  async getEmailAttempts(attemptId) {
    if (isMongoConnected) return EmailAttempt.find({ attemptId }).sort({ createdAt: 1 }).lean();
    return (readLocalData().emailAttempts || []).filter(a => a.attemptId === attemptId).sort((a,b) => new Date(a.createdAt || a.startedAt)-new Date(b.createdAt || b.startedAt));
  },

  async getEmailAttemptsForJob(jobId) {
    if (isMongoConnected) return EmailAttempt.find({ jobId }).sort({ createdAt: 1, _id: 1 }).lean();
    return (readLocalData().emailAttempts || [])
      .filter(a => a.jobId === jobId)
      .sort((a, b) => new Date(a.createdAt || a.startedAt || 0) - new Date(b.createdAt || b.startedAt || 0));
  },

  async getLatestAttemptsByJob(jobId) {
    const rows = await this.getEmailAttemptsForJob(jobId);
    const latestByAttempt = new Map();
    for (const row of rows) {
      const key = row.attemptId || row.recordId || row.idempotencyKey;
      latestByAttempt.set(key, row);
    }
    return Array.from(latestByAttempt.values()).sort(
      (a, b) => new Date(b.createdAt || b.completedAt || b.startedAt || 0) - new Date(a.createdAt || a.completedAt || a.startedAt || 0)
    );
  },

  async findLatestAttemptForEvent(eventId) {
    if (isMongoConnected) return EmailAttempt.findOne({ eventId }).sort({ createdAt: -1, _id: -1 }).lean();
    return (readLocalData().emailAttempts || []).filter(a => a.eventId === eventId).reverse().sort((a,b) => new Date(b.createdAt || b.completedAt || b.startedAt)-new Date(a.createdAt || a.completedAt || a.startedAt))[0] || null;
  },

  // ── Per-Job Mutable Send Locks with Monotonic Fencing Tokens (JF-144) ──────
  async verifyJobSendLockIndex(options = {}) {
    if (!isMongoConnected) {
      return { ok: true, mode: 'local', exists: true, reason: '' };
    }
    if (_jobSendLockIndexVerified && !options.force) {
      return { ok: true, mode: 'mongodb', exists: true, cached: true, reason: '' };
    }
    const result = await verifyJobSendLockIndexInDb(mongoose.connection.db);
    if (!result.ok) {
      _jobSendLockIndexVerified = false;
      const err = new Error(`JOB_SEND_LOCK_INDEX_MISSING: ${result.reason} Run: node migrations/add-jobsendlock-index.js`);
      err.code = 'JOB_SEND_LOCK_INDEX_MISSING';
      if (options.throwOnMissing !== false) throw err;
      return { ...result, mode: 'mongodb' };
    }
    _jobSendLockIndexVerified = true;
    return { ...result, mode: 'mongodb' };
  },

  async getJobSendLock(jobId) {
    if (isMongoConnected) {
      return await JobSendLock.findOne({ jobId }).lean();
    }
    const local = readLocalData();
    return (local.sendLocks || []).find(l => l.jobId === jobId) || null;
  },

  async acquireJobSendLock(jobId, options = {}) {
    const now = new Date();
    const leaseMs = Number(options.leaseMs || 5 * 60 * 1000);
    const leaseExpiresAt = new Date(now.getTime() + leaseMs);
    const ownerId = options.ownerId || `worker-${crypto.randomUUID()}`;
    const eventId = options.eventId || '';
    const attemptId = options.attemptId || '';

    if (isMongoConnected) {
      // Fail closed if the required unique index on jobsendlocks.jobId is absent.
      await this.verifyJobSendLockIndex();

      // 1. Atomic acquire if lock document already exists in 'free' state.
      const acquired = await JobSendLock.findOneAndUpdate(
        { jobId, status: 'free' },
        {
          $set: {
            status: 'locked',
            ownerId,
            eventId,
            attemptId,
            acquiredAt: now,
            leaseExpiresAt,
            releasedAt: null,
            lastError: ''
          },
          $inc: { fencingToken: 1 }
        },
        { returnDocument: 'after' }
      ).lean();
      if (acquired) return { acquired: true, lock: acquired };

      // 2. If no document exists yet, insert atomically with fencingToken = 1.
      const existing = await JobSendLock.findOne({ jobId }).lean();
      if (!existing) {
        try {
          const created = await JobSendLock.create({
            jobId,
            status: 'locked',
            ownerId,
            eventId,
            attemptId,
            fencingToken: 1,
            acquiredAt: now,
            leaseExpiresAt,
            releasedAt: null,
            lastOutcome: '',
            providerMessageId: '',
            lastError: ''
          });
          return { acquired: true, lock: created.toObject ? created.toObject() : created };
        } catch (err) {
          if (err && err.code === 11000) {
            // Concurrent first insert won; retry conditional acquire on 'free' once.
            const retry = await JobSendLock.findOneAndUpdate(
              { jobId, status: 'free' },
              {
                $set: {
                  status: 'locked',
                  ownerId,
                  eventId,
                  attemptId,
                  acquiredAt: now,
                  leaseExpiresAt,
                  releasedAt: null,
                  lastError: ''
                },
                $inc: { fencingToken: 1 }
              },
              { returnDocument: 'after' }
            ).lean();
            if (retry) return { acquired: true, lock: retry };
          } else {
            throw err;
          }
        }
      }

      // 3. Never auto-steal 'locked', 'ambiguous', or 'accepted'.
      const current = await JobSendLock.findOne({ jobId }).lean();
      return { acquired: false, lock: current };
    }

    // Local JSON fallback (single-process dev/test)
    const local = readLocalData();
    local.sendLocks = local.sendLocks || [];
    let lock = local.sendLocks.find(l => l.jobId === jobId);
    if (!lock) {
      lock = {
        jobId,
        status: 'locked',
        ownerId,
        eventId,
        attemptId,
        fencingToken: 1,
        acquiredAt: now.toISOString(),
        leaseExpiresAt: leaseExpiresAt.toISOString(),
        releasedAt: null,
        lastOutcome: '',
        providerMessageId: '',
        lastError: ''
      };
      local.sendLocks.push(lock);
      writeLocalData(local);
      return { acquired: true, lock: { ...lock } };
    }
    if (lock.status !== 'free') {
      return { acquired: false, lock: { ...lock } };
    }
    lock.status = 'locked';
    lock.ownerId = ownerId;
    lock.eventId = eventId;
    lock.attemptId = attemptId;
    lock.fencingToken = (Number(lock.fencingToken) || 0) + 1;
    lock.acquiredAt = now.toISOString();
    lock.leaseExpiresAt = leaseExpiresAt.toISOString();
    lock.releasedAt = null;
    lock.lastError = '';
    writeLocalData(local);
    return { acquired: true, lock: { ...lock } };
  },

  async transitionJobSendLock(jobId, ownerId, fencingToken, outcome, details = {}) {
    const now = new Date();
    const numericToken = Number(fencingToken);
    let nextStatus = 'ambiguous';
    if (outcome === 'confirmed_failure' || outcome === 'release_before_smtp') {
      nextStatus = 'free';
    } else if (outcome === 'accepted_by_provider') {
      nextStatus = 'accepted';
    } else {
      nextStatus = 'ambiguous';
    }

    if (isMongoConnected) {
      const update = {
        status: nextStatus,
        lastOutcome: outcome,
        leaseExpiresAt: null,
        releasedAt: nextStatus === 'free' ? now : null,
        lastError: details.error || ''
      };
      if (nextStatus === 'free') {
        update.ownerId = '';
        update.eventId = '';
        update.attemptId = '';
      }
      if (nextStatus === 'accepted') {
        update.providerMessageId = details.providerMessageId || '';
      }
      return await JobSendLock.findOneAndUpdate(
        { jobId, status: 'locked', ownerId, fencingToken: numericToken },
        { $set: update },
        { returnDocument: 'after' }
      ).lean();
    }

    const local = readLocalData();
    local.sendLocks = local.sendLocks || [];
    const lock = local.sendLocks.find(
      l => l.jobId === jobId &&
        l.status === 'locked' &&
        l.ownerId === ownerId &&
        Number(l.fencingToken) === numericToken
    );
    if (!lock) return null;
    lock.status = nextStatus;
    lock.lastOutcome = outcome;
    lock.leaseExpiresAt = null;
    lock.releasedAt = nextStatus === 'free' ? now.toISOString() : null;
    lock.lastError = details.error || '';
    if (nextStatus === 'free') {
      lock.ownerId = '';
      lock.eventId = '';
      lock.attemptId = '';
    }
    if (nextStatus === 'accepted') {
      lock.providerMessageId = details.providerMessageId || '';
    }
    writeLocalData(local);
    return { ...lock };
  },

  async recoverExpiredJobSendLocks() {
    const now = new Date();
    let recovered = 0;

    if (isMongoConnected) {
      const expiredLocks = await JobSendLock.find({
        status: 'locked',
        leaseExpiresAt: { $ne: null, $lte: now }
      }).lean();

      for (const lock of expiredLocks) {
        const jobAttempts = await this.getLatestAttemptsByJob(lock.jobId);
        const accepted = jobAttempts.find(a => a.status === 'accepted_by_provider');
        const inFlight = jobAttempts.find(a => a.status === 'in_flight');
        const ambiguous = jobAttempts.find(a => a.status === 'ambiguous');
        const lockAttempt = lock.attemptId ? jobAttempts.find(a => a.attemptId === lock.attemptId) : null;

        if (accepted) {
          const updated = await JobSendLock.findOneAndUpdate(
            { jobId: lock.jobId, status: 'locked', fencingToken: lock.fencingToken, leaseExpiresAt: { $lte: now } },
            {
              $set: {
                status: 'accepted',
                leaseExpiresAt: null,
                lastOutcome: 'accepted_by_provider',
                providerMessageId: accepted.providerMessageId || '',
                lastError: ''
              }
            },
            { returnDocument: 'after' }
          ).lean();
          if (updated) {
            const jobDoc = await Job.findOneAndUpdate(
              { jobId: lock.jobId },
              { status: 'Email sent', sentAt: accepted.completedAt || now, messageId: accepted.providerMessageId || '', scheduledAt: null, failureReason: '' },
              { new: true }
            ).lean();
            await this.addApplication({
              appId: crypto.randomUUID(),
              jobId: lock.jobId,
              company: jobDoc?.parsed?.company || 'Not specified',
              title: jobDoc?.parsed?.title || 'Not specified',
              recipient: accepted.recipient || jobDoc?.recipient || '',
              profileId: jobDoc?.selectedProfileId || 'fullstack',
              status: 'Email sent',
              sentAt: accepted.completedAt || now,
              messageId: accepted.providerMessageId || ''
            }).catch(() => {});
            recovered++;
          }
          continue;
        }

        if (lockAttempt && lockAttempt.status === 'confirmed_failure' && !inFlight && !ambiguous) {
          const updated = await JobSendLock.findOneAndUpdate(
            { jobId: lock.jobId, status: 'locked', fencingToken: lock.fencingToken, leaseExpiresAt: { $lte: now } },
            {
              $set: {
                status: 'free',
                ownerId: '',
                eventId: '',
                attemptId: '',
                leaseExpiresAt: null,
                releasedAt: now,
                lastOutcome: 'confirmed_failure',
                lastError: lockAttempt.error || ''
              }
            },
            { returnDocument: 'after' }
          ).lean();
          if (updated) recovered++;
          continue;
        }

        // Unresolved lock (in_flight, no attempt outcome, or ambiguous): NEVER release to 'free'.
        if (inFlight) {
          await this.finishEmailAttempt(inFlight.attemptId, {
            status: 'ambiguous',
            failureClass: 'worker_lease_expired',
            error: 'Worker send-lock lease expired during unresolved send.'
          });
        }
        const updated = await JobSendLock.findOneAndUpdate(
          { jobId: lock.jobId, status: 'locked', fencingToken: lock.fencingToken, leaseExpiresAt: { $lte: now } },
          {
            $set: {
              status: 'ambiguous',
              leaseExpiresAt: null,
              lastOutcome: 'worker_lease_expired',
              lastError: 'Send-lock lease expired while SMTP outcome was unresolved.'
            }
          },
          { returnDocument: 'after' }
        ).lean();
        if (updated) {
          await Job.updateOne(
            { jobId: lock.jobId, status: 'Sending' },
            { status: 'Ambiguous', failureReason: 'Send-lock lease expired while email outcome was unresolved.' }
          );
          if (lock.eventId) {
            await ScheduledEvent.updateOne(
              { eventId: lock.eventId, status: { $in: ['pending', 'claimed'] } },
              { status: 'ambiguous', lastError: 'Send-lock expired; requires reconciliation.', claimedBy: '', leaseExpiresAt: null }
            );
          }
          recovered++;
        }
      }
      return recovered;
    }

    // Local JSON fallback
    const local = readLocalData();
    local.sendLocks = local.sendLocks || [];
    let changed = false;

    for (const lock of local.sendLocks) {
      if (lock.status !== 'locked' || !lock.leaseExpiresAt || new Date(lock.leaseExpiresAt) > now) continue;

      const latestByAttempt = new Map();
      const sorted = (local.emailAttempts || [])
        .filter(a => a.jobId === lock.jobId)
        .sort((a, b) => new Date(a.createdAt || a.startedAt || 0) - new Date(b.createdAt || b.startedAt || 0));
      for (const row of sorted) {
        latestByAttempt.set(row.attemptId || row.recordId || row.idempotencyKey, row);
      }
      const jobAttempts = Array.from(latestByAttempt.values());
      const accepted = jobAttempts.find(a => a.status === 'accepted_by_provider');
      const inFlight = jobAttempts.find(a => a.status === 'in_flight');
      const ambiguous = jobAttempts.find(a => a.status === 'ambiguous');
      const lockAttempt = lock.attemptId ? jobAttempts.find(a => a.attemptId === lock.attemptId) : null;

      if (accepted) {
        lock.status = 'accepted';
        lock.leaseExpiresAt = null;
        lock.lastOutcome = 'accepted_by_provider';
        lock.providerMessageId = accepted.providerMessageId || '';
        lock.lastError = '';
        const job = (local.jobs || []).find(j => j.id === lock.jobId || j.jobId === lock.jobId);
        if (job) {
          job.status = 'Email sent';
          job.sentAt = accepted.completedAt || now.toISOString();
          job.messageId = accepted.providerMessageId || '';
          job.scheduledAt = null;
        }
        local.applications = local.applications || [];
        if (!local.applications.some(app => app.jobId === lock.jobId && app.status === 'Email sent')) {
          local.applications.push({
            appId: crypto.randomUUID(),
            jobId: lock.jobId,
            company: job?.parsed?.company || 'Not specified',
            title: job?.parsed?.title || 'Not specified',
            recipient: accepted.recipient || job?.recipient || '',
            profileId: job?.selectedProfileId || 'fullstack',
            status: 'Email sent',
            sentAt: accepted.completedAt || now.toISOString(),
            messageId: accepted.providerMessageId || ''
          });
        }
        recovered++; changed = true; continue;
      }

      if (lockAttempt && lockAttempt.status === 'confirmed_failure' && !inFlight && !ambiguous) {
        lock.status = 'free';
        lock.ownerId = '';
        lock.eventId = '';
        lock.attemptId = '';
        lock.leaseExpiresAt = null;
        lock.releasedAt = now.toISOString();
        lock.lastOutcome = 'confirmed_failure';
        lock.lastError = lockAttempt.error || '';
        recovered++; changed = true; continue;
      }

      if (inFlight) {
        local.emailAttempts.push({
          ...inFlight,
          recordId: crypto.randomUUID(),
          status: 'ambiguous',
          failureClass: 'worker_lease_expired',
          error: 'Worker send-lock lease expired during unresolved send.',
          completedAt: now.toISOString(),
          createdAt: now.toISOString()
        });
      }
      lock.status = 'ambiguous';
      lock.leaseExpiresAt = null;
      lock.lastOutcome = 'worker_lease_expired';
      lock.lastError = 'Send-lock lease expired while SMTP outcome was unresolved.';
      const job = (local.jobs || []).find(j => j.id === lock.jobId || j.jobId === lock.jobId);
      if (job && job.status === 'Sending') {
        job.status = 'Ambiguous';
        job.failureReason = 'Send-lock lease expired while email outcome was unresolved.';
      }
      if (lock.eventId) {
        const evt = (local.scheduledEvents || []).find(e => e.eventId === lock.eventId && ['pending', 'claimed'].includes(e.status));
        if (evt) {
          evt.status = 'ambiguous';
          evt.lastError = 'Send-lock expired; requires reconciliation.';
          evt.claimedBy = '';
          evt.leaseExpiresAt = null;
        }
      }
      recovered++; changed = true;
    }

    if (changed) writeLocalData(local);
    return recovered;
  },

  // ── System Health & Scheduler Heartbeats ───────────────────────────────────
  async recordHeartbeat(component, metrics = {}, details = '') {
    if (isMongoConnected) {
      return await SystemHealth.findOneAndUpdate(
        { component },
        { lastHeartbeat: new Date(), metrics, details },
        { upsert: true, new: true }
      ).lean();
    }
    const local = readLocalData();
    local.systemHealth = local.systemHealth || {};
    local.systemHealth[component] = {
      lastHeartbeat: new Date().toISOString(),
      metrics,
      details
    };
    writeLocalData(local);
    return local.systemHealth[component];
  },

  async getSystemHealth() {
    if (isMongoConnected) {
      return await SystemHealth.find().lean();
    }
    const local = readLocalData();
    return Object.entries(local.systemHealth || {}).map(([component, val]) => ({
      component,
      ...val
    }));
  },

  // ── Reconcile In-Flight & Stuck Jobs (Crash / Timeout Recovery) ──────────────
  async reconcileStuckJobs(timeoutMs = 5 * 60 * 1000) {
    const threshold = new Date(Date.now() - timeoutMs);
    const results = { reconciledJobs: 0, reconciledAttempts: 0 };

    if (isMongoConnected) {
      // 1. Reconcile Jobs stuck in 'Sending'
      const stuckJobs = await Job.find({
        status: 'Sending',
        updatedAt: { $lte: threshold }
      });
      for (const j of stuckJobs) {
        j.status = 'Ambiguous';
        j.failureReason = 'Dispatch timed out or server restarted while in-flight. Marked Ambiguous to prevent duplicate delivery.';
        await j.save();
        results.reconciledJobs++;
      }

      // 2. Reconcile EmailAttempts stuck in 'in_flight' (append-only; never mutate historical record)
      const inflightAttempts = await EmailAttempt.find({
        status: 'in_flight',
        startedAt: { $lte: threshold }
      }).lean();
      for (const a of inflightAttempts) {
        const latest = await EmailAttempt.findOne({ attemptId: a.attemptId }).sort({ createdAt: -1, _id: -1 }).lean();
        if (latest && latest.status === 'in_flight') {
          await this.appendEmailAttemptOutcome({
            ...latest,
            status: 'ambiguous',
            failureClass: 'stale_in_flight_timeout',
            error: 'Dispatch process unconfirmed within timeout window. Requires manual reconciliation.',
            completedAt: new Date()
          });
          results.reconciledAttempts++;
        }
      }
      return results;
    }

    const local = readLocalData();
    let modified = false;
    (local.jobs || []).forEach(j => {
      if (j.status === 'Sending') {
        const updated = j.updatedAt ? new Date(j.updatedAt) : new Date(j.createdAt || 0);
        if (updated <= threshold) {
          j.status = 'Ambiguous';
          j.failureReason = 'Dispatch timed out or server restarted while in-flight. Marked Ambiguous to prevent duplicate delivery.';
          results.reconciledJobs++;
          modified = true;
        }
      }
    });

    const attemptsById = new Map();
    for (const a of (local.emailAttempts || [])) {
      const prev = attemptsById.get(a.attemptId);
      const aTime = new Date(a.createdAt || a.completedAt || a.startedAt || 0).getTime();
      const pTime = prev ? new Date(prev.createdAt || prev.completedAt || prev.startedAt || 0).getTime() : -1;
      if (!prev || aTime >= pTime) attemptsById.set(a.attemptId, a);
    }
    for (const latest of attemptsById.values()) {
      if (latest.status === 'in_flight') {
        const started = latest.startedAt ? new Date(latest.startedAt) : new Date(0);
        if (started <= threshold) {
          const { _id, __v, createdAt, updatedAt, ...fields } = latest;
          local.emailAttempts.push({
            ...fields,
            recordId: crypto.randomUUID(),
            status: 'ambiguous',
            failureClass: 'stale_in_flight_timeout',
            error: 'Dispatch process unconfirmed within timeout window. Requires manual reconciliation.',
            completedAt: new Date().toISOString(),
            createdAt: new Date().toISOString()
          });
          results.reconciledAttempts++;
          modified = true;
        }
      }
    }

    if (modified) writeLocalData(local);
    return results;
  },

  // ── Scheduled Events (Transactional Outbox Core) ───────────────────────────
  async createScheduledEvent(eventData) {
    if (isMongoConnected) {
      return await ScheduledEvent.create(eventData);
    }
    const local = readLocalData();
    local.scheduledEvents = local.scheduledEvents || [];
    const activeStatuses = ['pending', 'claimed'];
    if (activeStatuses.includes(eventData.status || 'pending') && local.scheduledEvents.some(
      e => e.jobId === eventData.jobId && activeStatuses.includes(e.status)
    )) {
      const err = new Error(`E11000 duplicate key error: active scheduled event already exists for jobId ${eventData.jobId}`);
      err.code = 11000;
      throw err;
    }
    local.scheduledEvents.push(eventData);
    writeLocalData(local);
    return eventData;
  },

  async getDueScheduledEvents() {
    const now = new Date();
    if (isMongoConnected) {
      return await ScheduledEvent.find({
        status: 'pending',
        scheduledAt: { $lte: now }
      }).sort({ scheduledAt: 1 }).lean();
    }
    const local = readLocalData();
    return (local.scheduledEvents || [])
      .filter(e => e.status === 'pending' && e.scheduledAt && new Date(e.scheduledAt) <= now)
      .sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt));
  },

  async claimScheduledEvent(eventId, workerId = 'scheduler', leaseMs = 120000) {
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + leaseMs);
    if (isMongoConnected) {
      return await ScheduledEvent.findOneAndUpdate(
        { eventId, status: 'pending', scheduledAt: { $lte: now } },
        { status: 'claimed', claimedAt: now, leaseExpiresAt, claimedBy: workerId },
        { new: true }
      ).lean();
    }
    const local = readLocalData();
    const evt = (local.scheduledEvents || []).find(
      e => e.eventId === eventId && e.status === 'pending' && e.scheduledAt && new Date(e.scheduledAt) <= now
    );
    if (!evt) return null;
    evt.status = 'claimed';
    evt.claimedAt = now.toISOString();
    evt.leaseExpiresAt = leaseExpiresAt.toISOString();
    evt.claimedBy = workerId;
    writeLocalData(local);
    return evt;
  },

  async claimNextScheduledEvent(workerId = 'scheduler', leaseMs = 120000) {
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + leaseMs);
    if (isMongoConnected) return ScheduledEvent.findOneAndUpdate(
      { status: 'pending', scheduledAt: { $lte: now } },
      { status: 'claimed', claimedAt: now, leaseExpiresAt, claimedBy: workerId },
      { sort: { scheduledAt: 1 }, new: true }
    ).lean();
    const local = readLocalData();
    const evt = (local.scheduledEvents || []).filter(e => e.status === 'pending' && new Date(e.scheduledAt) <= now).sort((a,b) => new Date(a.scheduledAt)-new Date(b.scheduledAt))[0];
    if (!evt) return null;
    evt.status = 'claimed'; evt.claimedAt = now.toISOString(); evt.leaseExpiresAt = leaseExpiresAt.toISOString(); evt.claimedBy = workerId;
    writeLocalData(local); return evt;
  },

  async ownsScheduledEvent(eventId, workerId) {
    const now = new Date();
    if (isMongoConnected) {
      return Boolean(await ScheduledEvent.exists({
        eventId,
        status: 'claimed',
        claimedBy: workerId,
        leaseExpiresAt: { $gt: now }
      }));
    }
    return (readLocalData().scheduledEvents || []).some(
      e => e.eventId === eventId && e.status === 'claimed' && e.claimedBy === workerId && (!e.leaseExpiresAt || new Date(e.leaseExpiresAt) > now)
    );
  },

  async transitionScheduledEvent(eventId, workerId, status, lastError = '') {
    if (isMongoConnected) return ScheduledEvent.findOneAndUpdate({ eventId, status: 'claimed', claimedBy: workerId }, { status, lastError, claimedBy: '', leaseExpiresAt: null, updatedAt: new Date() }, { new: true }).lean();
    const local = readLocalData(); const event = (local.scheduledEvents || []).find(e => e.eventId === eventId && e.status === 'claimed' && e.claimedBy === workerId);
    if (!event) return null;
    event.status = status; event.lastError = lastError; event.claimedBy = ''; event.leaseExpiresAt = null;
    writeLocalData(local); return event;
  },

  async incrementScheduledEventRetry(eventId, workerId, lastError = '', backoffMs = null) {
    const now = new Date();
    if (isMongoConnected) {
      const current = await ScheduledEvent.findOne({ eventId, status: 'claimed', claimedBy: workerId }).lean();
      if (!current) return null;
      const delayMs = backoffMs !== null ? backoffMs : Math.min(30000 * Math.pow(2, current.retryCount || 0), 15 * 60 * 1000);
      const nextScheduledAt = new Date(now.getTime() + delayMs);
      return ScheduledEvent.findOneAndUpdate(
        { eventId, status: 'claimed', claimedBy: workerId },
        { $inc: { retryCount: 1 }, $set: { status: 'pending', lastError, scheduledAt: nextScheduledAt, claimedBy: '', leaseExpiresAt: null, claimedAt: null } },
        { new: true }
      ).lean();
    }
    const local = readLocalData(); const event = (local.scheduledEvents || []).find(e => e.eventId === eventId && e.status === 'claimed' && e.claimedBy === workerId);
    if (!event) return null;
    const delayMs = backoffMs !== null ? backoffMs : Math.min(30000 * Math.pow(2, event.retryCount || 0), 15 * 60 * 1000);
    event.retryCount = (event.retryCount || 0) + 1;
    event.status = 'pending';
    event.lastError = lastError;
    event.scheduledAt = new Date(now.getTime() + delayMs).toISOString();
    event.claimedBy = ''; event.leaseExpiresAt = null; event.claimedAt = null;
    writeLocalData(local); return event;
  },

  async recoverExpiredScheduledEvents(options = {}) {
    const now = new Date(); let recovered = 0;
    const maxRetries = options.maxRetries ?? 2;
    const baseBackoffMs = options.backoffMs ?? 30000;

    if (isMongoConnected) {
      const expired = await ScheduledEvent.find({ status: 'claimed', leaseExpiresAt: { $lte: now } }).lean();
      for (const event of expired) {
        // JF-144: Inspect ALL latest attempts for the jobId, not only the current eventId.
        const jobAttempts = await this.getLatestAttemptsByJob(event.jobId);
        const acceptedAttempt = jobAttempts.find(a => a.status === 'accepted_by_provider');
        const inFlightAttempt = jobAttempts.find(a => a.status === 'in_flight');
        const ambiguousAttempt = jobAttempts.find(a => a.status === 'ambiguous');
        const eventAttempt = jobAttempts.find(a => a.eventId === event.eventId) || await EmailAttempt.findOne({ eventId: event.eventId }).sort({ createdAt: -1 }).lean();

        if (acceptedAttempt) {
          await ScheduledEvent.updateOne({ eventId: event.eventId, status: 'claimed', leaseExpiresAt: { $lte: now } }, { status: 'processed', lastError: '', claimedBy: '', leaseExpiresAt: null });
          const jobDoc = await Job.findOneAndUpdate(
            { jobId: event.jobId },
            { status: 'Email sent', sentAt: acceptedAttempt.completedAt || now, messageId: acceptedAttempt.providerMessageId || '', scheduledAt: null, failureReason: '' },
            { new: true }
          ).lean();
          await this.addApplication({
            appId: crypto.randomUUID(),
            jobId: event.jobId,
            company: jobDoc?.parsed?.company || 'Not specified',
            title: jobDoc?.parsed?.title || 'Not specified',
            recipient: acceptedAttempt.recipient || jobDoc?.recipient || '',
            profileId: jobDoc?.selectedProfileId || 'fullstack',
            status: 'Email sent',
            sentAt: acceptedAttempt.completedAt || now,
            messageId: acceptedAttempt.providerMessageId || ''
          }).catch(() => {});
          recovered++;
          continue;
        }
        if (inFlightAttempt) {
          await this.finishEmailAttempt(inFlightAttempt.attemptId, {
            status: 'ambiguous',
            failureClass: 'worker_lease_expired',
            error: 'Worker lease expired during unresolved send.'
          });
          await ScheduledEvent.updateOne({ eventId: event.eventId, status: 'claimed', leaseExpiresAt: { $lte: now } }, { status: 'ambiguous', lastError: 'Attempt requires reconciliation.', claimedBy: '', leaseExpiresAt: null });
          await Job.updateOne({ jobId: event.jobId, status: 'Sending' }, { status: 'Ambiguous', failureReason: 'Worker lease expired while email outcome was unresolved.' });
          recovered++;
          continue;
        }
        if (ambiguousAttempt) {
          await ScheduledEvent.updateOne({ eventId: event.eventId, status: 'claimed', leaseExpiresAt: { $lte: now } }, { status: 'ambiguous', lastError: 'Attempt requires reconciliation.', claimedBy: '', leaseExpiresAt: null });
          await Job.updateOne({ jobId: event.jobId, status: 'Sending' }, { status: 'Ambiguous', failureReason: ambiguousAttempt.error || 'Email outcome is ambiguous; requires reconciliation.' });
          recovered++;
          continue;
        }
        if (eventAttempt) {
          if (eventAttempt.status === 'confirmed_failure') {
            const canRetry = (event.retryCount || 0) < maxRetries;
            const delayMs = Math.min(baseBackoffMs * Math.pow(2, event.retryCount || 0), 15 * 60 * 1000);
            if (canRetry) {
              await ScheduledEvent.updateOne(
                { eventId: event.eventId, status: 'claimed', leaseExpiresAt: { $lte: now } },
                { status: 'pending', $inc: { retryCount: 1 }, scheduledAt: new Date(now.getTime() + delayMs), lastError: eventAttempt.error || 'Confirmed failure recovered for retry.', claimedBy: '', leaseExpiresAt: null, claimedAt: null }
              );
            } else {
              await ScheduledEvent.updateOne(
                { eventId: event.eventId, status: 'claimed', leaseExpiresAt: { $lte: now } },
                { status: 'failed', lastError: eventAttempt.error || 'Retry limit reached.', claimedBy: '', leaseExpiresAt: null }
              );
            }
            await Job.updateOne(
              { jobId: event.jobId, status: 'Sending' },
              { status: canRetry ? 'Scheduled' : 'Schedule failed', failureReason: eventAttempt.error || 'Confirmed SMTP failure.' }
            );
            recovered++;
            continue;
          }
          await ScheduledEvent.updateOne({ eventId: event.eventId, status: 'claimed', leaseExpiresAt: { $lte: now } }, { status: 'ambiguous', lastError: 'Attempt requires reconciliation.', claimedBy: '', leaseExpiresAt: null });
          await Job.updateOne({ jobId: event.jobId, status: 'Sending' }, { status: 'Ambiguous', failureReason: 'Worker lease expired while email outcome was unresolved.' });
          recovered++;
        } else {
          const result = await ScheduledEvent.updateOne({ eventId: event.eventId, status: 'claimed', leaseExpiresAt: { $lte: now } }, { status: 'pending', claimedAt: null, leaseExpiresAt: null, claimedBy: '' });
          if (result.modifiedCount) {
            await Job.updateOne({ jobId: event.jobId, status: { $nin: ['Email sent', 'Ambiguous'] } }, { status: 'Scheduled', failureReason: '' });
            recovered += result.modifiedCount;
          }
        }
      }

      // Partial state reconciliation for jobs stuck in Sending whose attempt already finished
      const sendingJobs = await Job.find({ status: 'Sending' }).lean();
      for (const job of sendingJobs) {
        const latestAttempt = await EmailAttempt.findOne({ jobId: job.jobId }).sort({ createdAt: -1 }).lean();
        if (!latestAttempt) continue;
        if (latestAttempt.status === 'accepted_by_provider') {
          await Job.updateOne(
            { jobId: job.jobId, status: 'Sending' },
            { status: 'Email sent', sentAt: latestAttempt.completedAt || now, messageId: latestAttempt.providerMessageId || '', scheduledAt: null, failureReason: '' }
          );
          if (latestAttempt.eventId) {
            await ScheduledEvent.updateOne({ eventId: latestAttempt.eventId, status: { $in: ['pending', 'claimed'] } }, { status: 'processed', claimedBy: '', leaseExpiresAt: null, lastError: '' });
          }
          recovered++;
        } else if (latestAttempt.status === 'ambiguous') {
          await Job.updateOne(
            { jobId: job.jobId, status: 'Sending' },
            { status: 'Ambiguous', failureReason: latestAttempt.error || 'Email outcome ambiguous; requires reconciliation.' }
          );
          if (latestAttempt.eventId) {
            await ScheduledEvent.updateOne({ eventId: latestAttempt.eventId, status: { $in: ['pending', 'claimed'] } }, { status: 'ambiguous', claimedBy: '', leaseExpiresAt: null });
          }
          recovered++;
        }
      }

      // Recover expired scheduling reservations where the process crashed before creating ScheduledEvent
      const reservedJobs = await Job.find({
        status: 'Scheduled',
        scheduleReservationExpiresAt: { $ne: null, $lte: now }
      }).lean();
      for (const rj of reservedJobs) {
        const activeEvt = await ScheduledEvent.exists({
          jobId: rj.jobId,
          status: { $in: ['pending', 'claimed'] }
        });
        if (activeEvt) {
          await Job.updateOne(
            { jobId: rj.jobId },
            { $set: { scheduleReservationExpiresAt: null, schedulePreviousStatus: '' } }
          );
        } else {
          await Job.updateOne(
            { jobId: rj.jobId, status: 'Scheduled', scheduleReservationExpiresAt: { $lte: now } },
            {
              $set: {
                status: rj.schedulePreviousStatus || 'Saved',
                scheduledAt: null,
                scheduleReservationExpiresAt: null,
                schedulePreviousStatus: '',
                failureReason: 'Scheduling reservation expired before event creation. Safe to retry.'
              }
            }
          );
          recovered++;
        }
      }

      recovered += await this.recoverExpiredJobSendLocks();
      return recovered;
    }
    const local = readLocalData(); let changed = false;
    const getLocalLatestForJob = (jobId) => {
      const latestByAttempt = new Map();
      const sorted = (local.emailAttempts || [])
        .filter(a => a.jobId === jobId)
        .sort((a, b) => new Date(a.createdAt || a.startedAt || 0) - new Date(b.createdAt || b.startedAt || 0));
      for (const row of sorted) {
        latestByAttempt.set(row.attemptId || row.recordId || row.idempotencyKey, row);
      }
      return Array.from(latestByAttempt.values()).sort(
        (a, b) => new Date(b.createdAt || b.completedAt || b.startedAt || 0) - new Date(a.createdAt || a.completedAt || a.startedAt || 0)
      );
    };
    for (const event of (local.scheduledEvents || [])) {
      if (event.status !== 'claimed' || !event.leaseExpiresAt || new Date(event.leaseExpiresAt) > now) continue;
      // JF-144: Inspect ALL latest attempts for the jobId, not only the current eventId.
      const jobAttempts = getLocalLatestForJob(event.jobId);
      const acceptedAttempt = jobAttempts.find(a => a.status === 'accepted_by_provider');
      const inFlightAttempt = jobAttempts.find(a => a.status === 'in_flight');
      const ambiguousAttempt = jobAttempts.find(a => a.status === 'ambiguous');
      const eventAttempt = jobAttempts.find(a => a.eventId === event.eventId);

      if (acceptedAttempt) {
        event.status = 'processed'; event.claimedBy = ''; event.leaseExpiresAt = null; event.lastError = '';
        const job = (local.jobs || []).find(j => j.id === event.jobId || j.jobId === event.jobId);
        if (job) { job.status = 'Email sent'; job.sentAt = acceptedAttempt.completedAt || now.toISOString(); job.messageId = acceptedAttempt.providerMessageId || ''; job.scheduledAt = null; }
        local.applications = local.applications || [];
        if (!local.applications.some(app => app.jobId === event.jobId && app.status === 'Email sent')) {
          local.applications.push({
            appId: crypto.randomUUID(),
            jobId: event.jobId,
            company: job?.parsed?.company || 'Not specified',
            title: job?.parsed?.title || 'Not specified',
            recipient: acceptedAttempt.recipient || job?.recipient || '',
            profileId: job?.selectedProfileId || 'fullstack',
            status: 'Email sent',
            sentAt: acceptedAttempt.completedAt || now.toISOString(),
            messageId: acceptedAttempt.providerMessageId || ''
          });
        }
        recovered++; changed = true; continue;
      }
      if (inFlightAttempt) {
        local.emailAttempts.push({
          ...inFlightAttempt,
          recordId: crypto.randomUUID(),
          status: 'ambiguous',
          failureClass: 'worker_lease_expired',
          error: 'Worker lease expired during unresolved send.',
          completedAt: now.toISOString(),
          createdAt: now.toISOString()
        });
        event.status = 'ambiguous'; event.claimedBy = ''; event.leaseExpiresAt = null; event.lastError = 'Attempt requires reconciliation.';
        const job = (local.jobs || []).find(j => j.id === event.jobId || j.jobId === event.jobId);
        if (job && job.status === 'Sending') { job.status = 'Ambiguous'; job.failureReason = 'Worker lease expired while email outcome was unresolved.'; }
        recovered++; changed = true; continue;
      }
      if (ambiguousAttempt) {
        event.status = 'ambiguous'; event.claimedBy = ''; event.leaseExpiresAt = null; event.lastError = 'Attempt requires reconciliation.';
        const job = (local.jobs || []).find(j => j.id === event.jobId || j.jobId === event.jobId);
        if (job && job.status === 'Sending') { job.status = 'Ambiguous'; job.failureReason = ambiguousAttempt.error || 'Email outcome is ambiguous; requires reconciliation.'; }
        recovered++; changed = true; continue;
      }
      if (eventAttempt) {
        if (eventAttempt.status === 'confirmed_failure') {
          const canRetry = (event.retryCount || 0) < maxRetries;
          const delayMs = Math.min(baseBackoffMs * Math.pow(2, event.retryCount || 0), 15 * 60 * 1000);
          if (canRetry) {
            event.status = 'pending'; event.retryCount = (event.retryCount || 0) + 1;
            event.scheduledAt = new Date(now.getTime() + delayMs).toISOString();
            event.claimedBy = ''; event.leaseExpiresAt = null; event.claimedAt = null;
          } else {
            event.status = 'failed'; event.claimedBy = ''; event.leaseExpiresAt = null;
          }
          const job = (local.jobs || []).find(j => j.id === event.jobId || j.jobId === event.jobId);
          if (job) job.status = event.status === 'pending' ? 'Scheduled' : 'Schedule failed';
          recovered++; changed = true; continue;
        }
        event.status = 'ambiguous'; event.claimedBy = ''; event.leaseExpiresAt = null;
        const job = (local.jobs || []).find(j => j.id === event.jobId || j.jobId === event.jobId);
        if (job && job.status === 'Sending') { job.status = 'Ambiguous'; job.failureReason = 'Worker lease expired while email outcome was unresolved.'; }
        recovered++;
      } else {
        event.status = 'pending'; event.claimedAt = null; event.leaseExpiresAt = null; event.claimedBy = ''; recovered++;
        const job = (local.jobs || []).find(j => j.id === event.jobId || j.jobId === event.jobId);
        if (job && !['Email sent', 'Ambiguous'].includes(job.status)) { job.status = 'Scheduled'; job.failureReason = ''; }
      }
      changed = true;
    }

    // Recover expired scheduling reservations in local fallback store
    for (const job of (local.jobs || [])) {
      if (job.status === 'Scheduled' && job.scheduleReservationExpiresAt && new Date(job.scheduleReservationExpiresAt) <= now) {
        const hasActiveEvt = (local.scheduledEvents || []).some(
          e => (e.jobId === job.id || e.jobId === job.jobId) && ['pending', 'claimed'].includes(e.status)
        );
        if (hasActiveEvt) {
          job.scheduleReservationExpiresAt = null;
          job.schedulePreviousStatus = '';
          changed = true;
        } else {
          job.status = job.schedulePreviousStatus || 'Saved';
          job.scheduledAt = null;
          job.scheduleReservationExpiresAt = null;
          job.schedulePreviousStatus = '';
          job.failureReason = 'Scheduling reservation expired before event creation. Safe to retry.';
          recovered++;
          changed = true;
        }
      }
    }

    if (changed) writeLocalData(local);
    recovered += await this.recoverExpiredJobSendLocks();
    return recovered;
  },

  async cancelPendingScheduledEvents(jobId) {
    if (isMongoConnected) return ScheduledEvent.updateMany({ jobId, status: 'pending' }, { status: 'cancelled', updatedAt: new Date() });
    const local = readLocalData(); let modifiedCount = 0;
    (local.scheduledEvents || []).forEach(e => { if (e.jobId === jobId && e.status === 'pending') { e.status = 'cancelled'; modifiedCount++; } });
    if (modifiedCount) writeLocalData(local); return { modifiedCount };
  },

  async completeScheduledEvent(eventId, status = 'processed', lastError = '') {
    if (isMongoConnected) {
      return await ScheduledEvent.findOneAndUpdate(
        { eventId },
        { status, lastError, updatedAt: new Date() },
        { new: true }
      ).lean();
    }
    const local = readLocalData();
    const evt = (local.scheduledEvents || []).find(e => e.eventId === eventId);
    if (!evt) return null;
    evt.status = status;
    evt.lastError = lastError;
    writeLocalData(local);
    return evt;
  },

  async cancelScheduledEventsForJob(jobId) {
    if (isMongoConnected) {
      return await ScheduledEvent.updateMany(
        { jobId, status: 'pending' },
        { status: 'cancelled' }
      );
    }
    const local = readLocalData();
    let count = 0;
    (local.scheduledEvents || []).forEach(e => {
      if (e.jobId === jobId && e.status === 'pending') {
        e.status = 'cancelled';
        count++;
      }
    });
    if (count > 0) writeLocalData(local);
    return { modifiedCount: count };
  },

  // ── Auditable Activity Logs ────────────────────────────────────────────────
  async logActivity({ entityType, entityId, action, details = {}, performedBy = 'system' }) {
    const logData = {
      logId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      entityType,
      entityId,
      action,
      details,
      performedBy,
      timestamp: new Date()
    };
    if (isMongoConnected) {
      return await ActivityLog.create(logData);
    }
    const local = readLocalData();
    local.activityLogs = local.activityLogs || [];
    local.activityLogs.unshift(logData);
    if (local.activityLogs.length > 500) local.activityLogs = local.activityLogs.slice(0, 500);
    writeLocalData(local);
    return logData;
  },

  async getActivityLogs(entityId = null, limit = 50) {
    if (isMongoConnected) {
      const query = entityId ? { entityId } : {};
      return await ActivityLog.find(query).sort({ timestamp: -1 }).limit(limit).lean();
    }
    const local = readLocalData();
    const list = entityId
      ? (local.activityLogs || []).filter(l => l.entityId === entityId)
      : (local.activityLogs || []);
    return list.slice(0, limit);
  },

  async getWatchdogCounts() {
    const now = new Date();
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
    if (isMongoConnected) {
      const [
        scheduledEventCount,
        overdueEventCount,
        failedEventCount,
        ambiguousAttemptCount,
        oldestUnprocessedEvent
      ] = await Promise.all([
        ScheduledEvent.countDocuments({ status: 'pending' }),
        ScheduledEvent.countDocuments({ status: 'pending', scheduledAt: { $lte: fiveMinutesAgo } }),
        ScheduledEvent.countDocuments({ status: 'failed' }),
        EmailAttempt.countDocuments({ status: 'ambiguous' }),
        ScheduledEvent.findOne({ status: 'pending', scheduledAt: { $lte: now } }).sort({ scheduledAt: 1 }).lean()
      ]);
      return {
        scheduledEventCount,
        overdueEventCount,
        failedEventCount,
        ambiguousAttemptCount,
        oldestUnprocessedEvent: oldestUnprocessedEvent ? {
          eventId: oldestUnprocessedEvent.eventId,
          jobId: oldestUnprocessedEvent.jobId,
          scheduledAt: oldestUnprocessedEvent.scheduledAt
        } : null
      };
    }
    const local = readLocalData();
    const events = local.scheduledEvents || [];
    const pendingEvents = events.filter(e => e.status === 'pending');
    const overdueEvents = pendingEvents.filter(e => e.scheduledAt && new Date(e.scheduledAt) <= fiveMinutesAgo);
    const failedEvents = events.filter(e => e.status === 'failed');
    const duePending = pendingEvents.filter(e => e.scheduledAt && new Date(e.scheduledAt) <= now).sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt));
    const attempts = local.emailAttempts || [];
    // Count distinct attemptIds whose latest record is ambiguous
    const latestByAttempt = new Map();
    for (const a of attempts) {
      latestByAttempt.set(a.attemptId, a);
    }
    let ambiguousAttemptCount = 0;
    for (const a of latestByAttempt.values()) {
      if (a.status === 'ambiguous') ambiguousAttemptCount++;
    }
    const oldest = duePending[0] || null;
    return {
      scheduledEventCount: pendingEvents.length,
      overdueEventCount: overdueEvents.length,
      failedEventCount: failedEvents.length,
      ambiguousAttemptCount,
      oldestUnprocessedEvent: oldest ? {
        eventId: oldest.eventId,
        jobId: oldest.jobId,
        scheduledAt: oldest.scheduledAt
      } : null
    };
  }
};

module.exports = { initDatabase, resetDatabaseStateForTests, db };
