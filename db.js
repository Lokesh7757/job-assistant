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
    skills: [String],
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
    enum: ['Needs review', 'Saved', 'Scheduled', 'Email sent', 'Applied manually', 'Interview', 'Rejected', 'Not relevant', 'Schedule failed'],
    default: 'Needs review',
    index: true
  },
  scheduledAt: { type: Date, default: null, index: true },
  sentAt: { type: Date, default: null },
  messageId: { type: String, default: '' },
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

const Job = mongoose.model('Job', JobSchema);
const Application = mongoose.model('Application', ApplicationSchema);

// ── Local JSON File Helpers (Fallback) ──────────────────────────────────────

function readLocalData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return { jobs: [], applications: [], telegramOffset: 0 };
  }
}

function writeLocalData(data) {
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

// ── Unified Database Access Layer ────────────────────────────────────────────

const db = {
  Job,
  Application,
  isConnected: () => isMongoConnected,
  getConnectionError: () => mongoConnectionError,

  async getAllJobs() {
    if (isMongoConnected) {
      const list = await Job.find().sort({ createdAt: -1 }).lean();
      return list.map(j => ({ ...j, id: j.jobId }));
    }
    return readLocalData().jobs;
  },

  async getJobById(id) {
    if (isMongoConnected) {
      const j = await Job.findOne({ jobId: id }).lean();
      return j ? { ...j, id: j.jobId } : null;
    }
    return readLocalData().jobs.find(j => j.id === id) || null;
  },

  async saveJob(jobData) {
    if (isMongoConnected) {
      const doc = await Job.findOneAndUpdate(
        { jobId: jobData.id || jobData.jobId },
        { ...jobData, jobId: jobData.id || jobData.jobId },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      ).lean();
      return { ...doc, id: doc.jobId };
    }

    const local = readLocalData();
    const idx = local.jobs.findIndex(j => j.id === jobData.id);
    if (idx >= 0) {
      local.jobs[idx] = { ...local.jobs[idx], ...jobData };
    } else {
      local.jobs.unshift(jobData);
    }
    writeLocalData(local);
    return jobData;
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
      return list.map(j => ({ ...j, id: j.jobId }));
    }
    return readLocalData().jobs.filter(j => j.status === 'Scheduled');
  },

  async getDueScheduledJobs() {
    const now = new Date();
    if (isMongoConnected) {
      const list = await Job.find({ status: 'Scheduled', scheduledAt: { $lte: now } }).lean();
      return list.map(j => ({ ...j, id: j.jobId }));
    }
    return readLocalData().jobs.filter(
      j => j.status === 'Scheduled' && j.scheduledAt && new Date(j.scheduledAt) <= now
    );
  },

  // Atomic claim to prevent duplicate sends across concurrent workers or triggers
  async claimDueScheduledJob(id) {
    if (isMongoConnected) {
      const doc = await Job.findOneAndUpdate(
        { jobId: id, status: 'Scheduled' },
        { status: 'Sending' },
        { new: true }
      ).lean();
      return doc ? { ...doc, id: doc.jobId } : null;
    }
    const local = readLocalData();
    const job = local.jobs.find(j => (j.id === id || j.jobId === id) && j.status === 'Scheduled');
    if (!job) return null;
    job.status = 'Sending';
    writeLocalData(local);
    return job;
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
  }
};

module.exports = { initDatabase, db };
