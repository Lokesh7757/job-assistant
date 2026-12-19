const crypto = require('crypto');

const STATUS_PRIORITY = {
  'Email sent': 100,
  'Interview': 95,
  'Applied manually': 90,
  'Ambiguous': 85,
  'Sending': 80,
  'Scheduled': 75,
  'Schedule failed': 70,
  'Saved': 50,
  'Needs review': 30,
  'Rejected': 20,
  'Not relevant': 10
};

function areGenuineDuplicates(jobs) {
  if (jobs.length < 2) return false;
  const normalize = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const baseRaw = normalize(jobs[0].parsed?.raw);
  const baseTitle = normalize(jobs[0].parsed?.title);
  const baseCompany = normalize(jobs[0].parsed?.company);
  const baseEmail = normalize(jobs[0].parsed?.email || jobs[0].recipient);

  return jobs.every(j => {
    const raw = normalize(j.parsed?.raw);
    if (baseRaw && raw) return raw === baseRaw;
    return (
      normalize(j.parsed?.title) === baseTitle &&
      normalize(j.parsed?.company) === baseCompany &&
      normalize(j.parsed?.email || j.recipient) === baseEmail
    );
  });
}

async function resolveDuplicateFingerprints(nativeDb, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const jobsCol = nativeDb.collection('jobs');
  const appsCol = nativeDb.collection('applications');
  const eventsCol = nativeDb.collection('scheduledevents');
  const attemptsCol = nativeDb.collection('emailattempts');
  const logsCol = nativeDb.collection('activitylogs');

  const duplicateGroups = await jobsCol.aggregate([
    { $match: { fingerprint: { $type: 'string', $ne: '' } } },
    { $group: { _id: '$fingerprint', count: { $sum: 1 }, jobIds: { $push: '$jobId' } } },
    { $match: { count: { $gt: 1 } } }
  ]).toArray();

  const summary = {
    dryRun,
    groupsFound: duplicateGroups.length,
    resolvedGroups: 0,
    archivedJobIds: [],
    canonicalJobIds: [],
    skippedDistinctGroups: [],
    repointedRecords: { applications: 0, scheduledEvents: 0, emailAttempts: 0 }
  };

  for (const group of duplicateGroups) {
    const fingerprint = group._id;
    const docs = await jobsCol.find({ jobId: { $in: group.jobIds } }).toArray();
    if (docs.length < 2) continue;

    if (!areGenuineDuplicates(docs)) {
      summary.skippedDistinctGroups.push({ fingerprint, jobIds: group.jobIds, reason: 'Content differs; manual review required.' });
      continue;
    }

    // Score each candidate for canonical selection
    const scored = [];
    for (const doc of docs) {
      const [appCount, attemptCount, eventCount] = await Promise.all([
        appsCol.countDocuments({ jobId: doc.jobId }),
        attemptsCol.countDocuments({ jobId: doc.jobId }),
        eventsCol.countDocuments({ jobId: doc.jobId })
      ]);
      const depCount = appCount + attemptCount + eventCount;
      const statusScore = STATUS_PRIORITY[doc.status] || 0;
      const createdMs = doc.createdAt ? new Date(doc.createdAt).getTime() : Number.MAX_SAFE_INTEGER;
      scored.push({ doc, statusScore, depCount, createdMs });
    }

    scored.sort((a, b) => {
      if (b.statusScore !== a.statusScore) return b.statusScore - a.statusScore;
      if (b.depCount !== a.depCount) return b.depCount - a.depCount;
      return a.createdMs - b.createdMs;
    });

    const canonical = scored[0].doc;
    const duplicates = scored.slice(1).map(s => s.doc);
    summary.canonicalJobIds.push(canonical.jobId);

    for (const dup of duplicates) {
      if (!dryRun) {
        const [appRes, evtRes, attRes] = await Promise.all([
          appsCol.updateMany({ jobId: dup.jobId }, { $set: { jobId: canonical.jobId, originalDuplicateJobId: dup.jobId } }),
          eventsCol.updateMany({ jobId: dup.jobId }, { $set: { jobId: canonical.jobId, originalDuplicateJobId: dup.jobId } }),
          attemptsCol.updateMany({ jobId: dup.jobId }, { $set: { jobId: canonical.jobId, originalDuplicateJobId: dup.jobId } })
        ]);
        summary.repointedRecords.applications += appRes.modifiedCount || 0;
        summary.repointedRecords.scheduledEvents += evtRes.modifiedCount || 0;
        summary.repointedRecords.emailAttempts += attRes.modifiedCount || 0;

        await jobsCol.updateOne(
          { jobId: dup.jobId },
          {
            $set: {
              status: 'Not relevant',
              isArchivedDuplicate: true,
              duplicateOf: canonical.jobId,
              originalFingerprint: fingerprint,
              archivedAt: new Date(),
              archivedReason: `Duplicate of canonical job ${canonical.jobId}`
            },
            $unset: { fingerprint: '' }
          }
        );

        await logsCol.insertOne({
          logId: crypto.randomUUID(),
          entityType: 'job',
          entityId: canonical.jobId,
          action: 'duplicate_archived',
          details: {
            canonicalJobId: canonical.jobId,
            archivedJobId: dup.jobId,
            originalFingerprint: fingerprint
          },
          performedBy: 'migration',
          timestamp: new Date(),
          createdAt: new Date(),
          updatedAt: new Date()
        });
      }
      summary.archivedJobIds.push(dup.jobId);
    }

    summary.resolvedGroups++;
  }

  return summary;
}

async function rollbackDuplicateResolution(nativeDb, archivedJobIds = []) {
  const jobsCol = nativeDb.collection('jobs');
  const appsCol = nativeDb.collection('applications');
  const eventsCol = nativeDb.collection('scheduledevents');
  const attemptsCol = nativeDb.collection('emailattempts');

  const query = archivedJobIds.length > 0
    ? { jobId: { $in: archivedJobIds }, isArchivedDuplicate: true }
    : { isArchivedDuplicate: true };
  const archivedDocs = await jobsCol.find(query).toArray();
  let restored = 0;

  for (const doc of archivedDocs) {
    // Drop unique fingerprint index if present so rollback can restore original duplicate state
    const indexes = await jobsCol.indexes();
    const fpIdx = indexes.find(i => i.key && i.key.fingerprint === 1 && i.unique);
    if (fpIdx) {
      await jobsCol.dropIndex(fpIdx.name);
    }

    await Promise.all([
      appsCol.updateMany({ originalDuplicateJobId: doc.jobId }, { $set: { jobId: doc.jobId }, $unset: { originalDuplicateJobId: '' } }),
      eventsCol.updateMany({ originalDuplicateJobId: doc.jobId }, { $set: { jobId: doc.jobId }, $unset: { originalDuplicateJobId: '' } }),
      attemptsCol.updateMany({ originalDuplicateJobId: doc.jobId }, { $set: { jobId: doc.jobId }, $unset: { originalDuplicateJobId: '' } })
    ]);

    await jobsCol.updateOne(
      { jobId: doc.jobId },
      {
        $set: {
          status: 'Needs review',
          fingerprint: doc.originalFingerprint || ''
        },
        $unset: {
          isArchivedDuplicate: '',
          duplicateOf: '',
          originalFingerprint: '',
          archivedAt: '',
          archivedReason: ''
        }
      }
    );
    restored++;
  }

  return { restored };
}

module.exports = { resolveDuplicateFingerprints, rollbackDuplicateResolution, areGenuineDuplicates };
