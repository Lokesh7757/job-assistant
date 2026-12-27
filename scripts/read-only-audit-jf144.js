/**
 * JF-144A — Strictly Read-Only Production Duplicate Application Audit
 *
 * Safety guarantees:
 *   - Reads ONLY READONLY_MONGODB_URI (never falls back to MONGODB_URI).
 *   - NEVER prints connection strings, credentials, recipient emails, subjects, or bodies.
 *   - Uses autoIndex: false and performs ONLY read/aggregate operations (0 writes).
 *   - Does NOT select canonical records or execute reconciliation.
 *
 * Usage:
 *   $env:READONLY_MONGODB_URI = "<read-only-mongodb-uri>"
 *   node scripts/read-only-audit-jf144.js
 */
const dns = require('dns');
dns.setServers(['1.1.1.1', '1.0.0.1']);

const mongoose = require('mongoose');

const TARGET_JOB = '1791824983932-lg9euy';

function classifyGroup({ apps, attempts, events }) {
  const hasActiveSchedule = events.some(e => e.status === 'pending' || e.status === 'claimed');
  if (hasActiveSchedule) {
    return 'Active scheduling conflict — manual review required';
  }

  const appMsgIds = [...new Set(
    apps.map(a => String(a.messageId || '').trim()).filter(Boolean)
  )];
  const acceptedProviderIds = [...new Set(
    attempts
      .filter(a => a.status === 'accepted_by_provider')
      .map(a => String(a.providerMessageId || '').trim())
      .filter(Boolean)
  )];

  const combinedIds = [...new Set([...appMsgIds, ...acceptedProviderIds])];

  if (combinedIds.length > 1) {
    return 'Different provider message IDs — manual review required';
  }

  if (combinedIds.length === 1 && appMsgIds.length === 1 && apps.every(a => String(a.messageId || '').trim() === combinedIds[0])) {
    return 'Same provider delivery evidence — potential duplicate record';
  }

  return 'Missing or inconclusive delivery evidence — manual review required';
}

(async () => {
  const uri = (process.env.READONLY_MONGODB_URI || '').trim();
  if (!uri) {
    console.error('FAIL-CLOSED: READONLY_MONGODB_URI is missing. Refusing to fall back to MONGODB_URI.');
    process.exit(1);
  }

  await mongoose.connect(uri, {
    autoIndex: false,
    serverSelectionTimeoutMS: 15000,
    readPreference: 'secondaryPreferred'
  });

  try {
    const nativeDb = mongoose.connection.db;
    const dbName = nativeDb.databaseName;

    const groups = await nativeDb.collection('applications').aggregate([
      { $match: { status: 'Email sent' } },
      {
        $group: {
          _id: { jobId: '$jobId', status: '$status' },
          count: { $sum: 1 },
          apps: {
            $push: {
              appId: '$appId',
              status: '$status',
              messageId: '$messageId',
              sentAt: '$sentAt',
              createdAt: '$createdAt',
              updatedAt: '$updatedAt'
            }
          }
        }
      },
      { $match: { count: { $gt: 1 } } },
      { $sort: { count: -1, '_id.jobId': 1 } }
    ]).toArray();

    const details = [];
    let eligibleForProposedReconciliation = 0;
    let manualReviewRequired = 0;

    for (const g of groups) {
      const jobId = g._id.jobId;
      const job = await nativeDb.collection('jobs').findOne(
        { jobId },
        { projection: { _id: 0, jobId: 1, status: 1, sentAt: 1, messageId: 1 } }
      );
      const attempts = await nativeDb.collection('emailattempts').find(
        { jobId },
        { projection: { _id: 0, attemptId: 1, eventId: 1, status: 1, providerMessageId: 1, startedAt: 1, completedAt: 1 } }
      ).sort({ createdAt: 1 }).toArray();
      const events = await nativeDb.collection('scheduledevents').find(
        { jobId },
        { projection: { _id: 0, eventId: 1, status: 1, scheduledAt: 1, retryCount: 1 } }
      ).sort({ createdAt: 1 }).toArray();
      const logs = await nativeDb.collection('activitylogs').find(
        { entityId: jobId },
        { projection: { _id: 0, logId: 1, action: 1, performedBy: 1, timestamp: 1 } }
      ).sort({ timestamp: 1 }).toArray();

      const classification = classifyGroup({ apps: g.apps, attempts, events });
      if (classification.startsWith('Same provider delivery evidence')) {
        eligibleForProposedReconciliation++;
      } else {
        manualReviewRequired++;
      }

      details.push({
        jobId,
        isKnownDuplicate: jobId === TARGET_JOB,
        duplicateAppCount: g.count,
        classification,
        applications: g.apps.sort((a, b) => new Date(a.createdAt || a.sentAt || 0) - new Date(b.createdAt || b.sentAt || 0)),
        job: job || null,
        emailAttempts: attempts,
        scheduledEvents: events,
        activityLogs: logs
      });
    }

    const totalAffectedRecords = groups.reduce((sum, g) => sum + g.count, 0);
    console.log(JSON.stringify({
      audit: 'JF-144A',
      database: dbName,
      readOnly: true,
      writesPerformed: 0,
      totalDuplicateGroups: groups.length,
      totalAffectedRecords,
      eligibleForProposedReconciliation,
      manualReviewRequired,
      groups: details
    }, null, 2));
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
})().catch(err => {
  const safeMsg = String(err?.message || '').replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[redacted-mongodb-uri]');
  const isDnsError =
    err?.syscall === 'querySrv' ||
    /querySrv|ENOTFOUND|ESERVFAIL|EAI_AGAIN/i.test(safeMsg) ||
    ['ENOTFOUND', 'ESERVFAIL', 'EAI_AGAIN', 'ETIMEOUT'].includes(err?.code);

  const payload = {
    audit: 'JF-144A',
    phase: isDnsError ? 'dns_resolution' : 'connection_or_query',
    errorName: err?.name || 'Error',
    ...(err?.code ? { errorCode: err.code } : {}),
    error: safeMsg
  };
  if (isDnsError) {
    payload.dnsServersConfigured = dns.getServers();
    payload.hint = 'DNS SRV lookup failed. Verify the Atlas cluster hostname (e.g. cluster0.<id>.mongodb.net), network/firewall access to UDP/TCP port 53, or use the non-SRV standard mongodb:// connection string from Atlas.';
  }
  console.error(JSON.stringify(payload, null, 2));
  process.exit(1);
});
