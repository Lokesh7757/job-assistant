require('dotenv').config();
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA_FILE = path.resolve(ROOT, 'data.json');

let isMongoConnected = false;
let mongoConnectionError = null;

const JobSchema = new mongoose.Schema({
  jobId: { type: String, required: true, unique: true, index: true },
  createdAt: { type: Date, default: Date.now },
  source: { type: String, default: 'manual' },
  sourceUrl: { type: String, default: '' },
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
    raw: String
  },
  ranking: [{
    id: String,
    name: String,
    resumeFile: String,
    displayName: String,
    score: Number,
    matched: [String]
  }],
  selectedProfileId: String,
  selectedResumeFile: String,
  recipient: String,
  emailDraft: {
    subject: String,
    body: String
  },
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
  sentAt: { type: Date, default: null },
  messageId: { type: String, default: '' },
  failureReason: { type: String, default: '' },
  linkedinUrl: { type: String, default: '' },
  fingerprint: { type: String, index: true },
  isTelegramConfig: { type: Boolean, default: false },
  telegramOffset: { type: Number, default: 0 }
}, { timestamps: true });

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
}, { timestamps: true });

const EmailAttemptSchema = new mongoose.Schema({
  attemptId: { type: String, required: true, unique: true, index: true },
  jobId: { type: String, required: true, index: true },
  idempotencyKey: { type: String, required: true, unique: true, index: true },
  recipient: { type: String, required: true },
  subject: String,
  status: {
    type: String,
    enum: ['in_flight', 'delivered', 'failed', 'ambiguous'],
    default: 'in_flight',
    index: true
  },
  startedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
  providerMessageId: { type: String, default: '' },
  error: { type: String, default: '' }
}, { timestamps: true });
EmailAttemptSchema.index({ idempotencyKey: 1 }, { unique: true });
EmailAttemptSchema.index({ jobId: 1, startedAt: -1 });

const ScheduledEventSchema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true, index: true },
  jobId: { type: String, required: true, index: true },
  scheduledAt: { type: Date, required: true, index: true },
  status: {
    type: String,
    enum: ['pending', 'claimed', 'processed', 'cancelled'],
    default: 'pending',
    index: true
  },
  retryCount: { type: Number, default: 0 },
  payload: { type: mongoose.Schema.Types.Mixed, default: {} },
  lastError: { type: String, default: '' }
}, { timestamps: true });
ScheduledEventSchema.index({ status: 1, scheduledAt: 1 });

const ActivityLogSchema = new mongoose.Schema({
  logId: { type: String, required: true, unique: true, index: true },
  entityType: { type: String, required: true, index: true }, // 'job' | 'scheduled_event' | 'email_attempt' | 'application'
  entityId: { type: String, required: true, index: true },
  action: { type: String, required: true }, // 'created' | 'scheduled' | 'cancelled' | 'dispatched' | 'reconciled' | 'deleted'
  details: { type: mongoose.Schema.Types.Mixed, default: {} },
  performedBy: { type: String, default: 'system' }, // 'user' | 'scheduler' | 'watchdog'
  timestamp: { type: Date, default: Date.now, index: true }
}, { timestamps: true });
ActivityLogSchema.index({ entityId: 1, timestamp: -1 });

const SystemHealthSchema = new mongoose.Schema({
  component: { type: String, required: true, unique: true, index: true },
  lastHeartbeat: { type: Date, default: Date.now },
  metrics: { type: mongoose.Schema.Types.Mixed, default: {} },
  details: { type: String, default: '' }
}, { timestamps: true });

const Job = mongoose.model('Job', JobSchema);
const Application = mongoose.model('Application', ApplicationSchema);
const EmailAttempt = mongoose.model('EmailAttempt', EmailAttemptSchema);
const ScheduledEvent = mongoose.model('ScheduledEvent', ScheduledEventSchema);
const ActivityLog = mongoose.model('ActivityLog', ActivityLogSchema);
const SystemHealth = mongoose.model('SystemHealth', SystemHealthSchema);

// ── Local JSON File Helpers (Fallback for Development Only) ──────────────────

function assertDurableStorage() {
  if (process.env.NODE_ENV === 'production' && !isMongoConnected) {
    throw new Error('DURABLE_STORAGE_UNAVAILABLE: MongoDB Atlas connection required in production mode. Local JSON fallback disabled.');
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

// ── Connect to MongoDB Atlas with auto-migration ─────────────────────────────

async function initDatabase() {
  const uri = (process.env.MONGODB_URI || '').trim();
  if (!uri) {
    console.log('ℹ️ MONGODB_URI not provided; using atomic local data.json store.');
    return;
  }

  try {
    console.log('Connecting to MongoDB Atlas...');
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
    isMongoConnected = true;
    mongoConnectionError = null;
    console.log('✅ Connected to MongoDB Atlas successfully!');

    // Auto-migrate from data.json if MongoDB is empty
    const jobCount = await Job.countDocuments();
    if (jobCount === 0) {
      const local = readLocalData();
      if (local.jobs && local.jobs.length > 0) {
        console.log(`Migrating ${local.jobs.length} existing jobs from data.json to MongoDB Atlas...`);
        for (const j of local.jobs) {
          await Job.create({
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
            messageId: j.messageId || '',
            fingerprint: j.fingerprint || ''
          }).catch(() => {});
        }
        console.log('✅ Migration to MongoDB Atlas complete!');
      }
    }
  } catch (err) {
    isMongoConnected = false;
    mongoConnectionError = err.message;
    console.warn(`⚠️ MongoDB Atlas connection notice: ${err.message}`);
    console.log('⚡ Active database: Operating seamlessly via local atomic storage fallback.');
  }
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
  ScheduledEvent,
  ActivityLog,
  SystemHealth,
  isConnected: () => isMongoConnected,
  getConnectionError: () => mongoConnectionError,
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
    if (isMongoConnected) {
      const doc = await Job.findOneAndUpdate(
        { jobId: jobData.id || jobData.jobId },
        { ...jobData, jobId: jobData.id || jobData.jobId },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      ).lean();
      return withISTFields({ ...doc, id: doc.jobId });
    }

    const local = readLocalData();
    const idx = local.jobs.findIndex(j => j.id === jobData.id);
    if (idx >= 0) {
      local.jobs[idx] = { ...local.jobs[idx], ...jobData };
    } else {
      local.jobs.unshift(jobData);
    }
    writeLocalData(local);
    return withISTFields(jobData);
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

  async addApplication(appData) {
    if (isMongoConnected) {
      return await Application.create(appData);
    }
    const local = readLocalData();
    local.applications.unshift(appData);
    writeLocalData(local);
    return appData;
  },

  async getScheduledJobs() {
    if (isMongoConnected) {
      const list = await Job.find({ status: 'Scheduled' }).sort({ scheduledAt: 1 }).lean();
      return list.map(j => withISTFields({ ...j, id: j.jobId }));
    }
    return readLocalData().jobs.filter(j => j.status === 'Scheduled').map(withISTFields);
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
      return await EmailAttempt.findOne({ idempotencyKey }).lean();
    }
    const local = readLocalData();
    return (local.emailAttempts || []).find(a => a.idempotencyKey === idempotencyKey) || null;
  },

  async completeEmailAttempt(idempotencyKey, updateData) {
    if (isMongoConnected) {
      return await EmailAttempt.findOneAndUpdate(
        { idempotencyKey },
        { ...updateData, completedAt: new Date() },
        { new: true }
      ).lean();
    }
    const local = readLocalData();
    local.emailAttempts = local.emailAttempts || [];
    const idx = local.emailAttempts.findIndex(a => a.idempotencyKey === idempotencyKey);
    if (idx >= 0) {
      local.emailAttempts[idx] = {
        ...local.emailAttempts[idx],
        ...updateData,
        completedAt: new Date().toISOString()
      };
      writeLocalData(local);
      return local.emailAttempts[idx];
    }
    return null;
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

      // 2. Reconcile EmailAttempts stuck in 'in_flight'
      const stuckAttempts = await EmailAttempt.find({
        status: 'in_flight',
        startedAt: { $lte: threshold }
      });
      for (const a of stuckAttempts) {
        a.status = 'ambiguous';
        a.error = 'Dispatch process unconfirmed within timeout window. Requires manual reconciliation.';
        a.completedAt = new Date();
        await a.save();
        results.reconciledAttempts++;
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

    (local.emailAttempts || []).forEach(a => {
      if (a.status === 'in_flight') {
        const started = a.startedAt ? new Date(a.startedAt) : new Date(0);
        if (started <= threshold) {
          a.status = 'ambiguous';
          a.error = 'Dispatch process unconfirmed within timeout window. Requires manual reconciliation.';
          a.completedAt = new Date().toISOString();
          results.reconciledAttempts++;
          modified = true;
        }
      }
    });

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
    return (local.scheduledEvents || []).filter(
      e => e.status === 'pending' && e.scheduledAt && new Date(e.scheduledAt) <= now
    );
  },

  async claimScheduledEvent(eventId) {
    if (isMongoConnected) {
      return await ScheduledEvent.findOneAndUpdate(
        { eventId, status: 'pending' },
        { status: 'claimed' },
        { new: true }
      ).lean();
    }
    const local = readLocalData();
    const evt = (local.scheduledEvents || []).find(e => e.eventId === eventId && e.status === 'pending');
    if (!evt) return null;
    evt.status = 'claimed';
    writeLocalData(local);
    return evt;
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
  }
};

module.exports = { initDatabase, db };
