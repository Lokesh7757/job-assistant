const dns = require('node:dns');

const CLOUDFLARE_DNS = ['1.1.1.1', '1.0.0.1'];
const PRODUCTION_DATABASE = 'job_assistant';

// Applies only to the current Node process. Call before connecting, in standalone tools only.
function configureJf144Dns(env = process.env, resolver = dns) {
  if (env.JF144_USE_CLOUDFLARE_DNS !== '1') return false;
  resolver.setServers(CLOUDFLARE_DNS);
  return true;
}

function databaseNameFromUri(uri) {
  // MongoDB URIs may contain multiple hosts, so parse the authority separately.
  const match = /^mongodb(?:\+srv)?:\/\/[^/?#]+\/([^/?#]+)(?:\?([^#]*))?$/i.exec(uri || '');
  if (!match) throw new Error('An explicit MongoDB database name is required.');
  let name;
  try { name = decodeURIComponent(match[1]); } catch { throw new Error('Invalid MongoDB database name.'); }
  // Reject connection-string options that could override the selected database.
  const params = new URLSearchParams(match[2] || '');
  if ([...params.keys()].some(key => key.toLowerCase() === 'dbname') || !/^[a-zA-Z0-9_-]+$/.test(name)) {
    throw new Error('Invalid or overridden MongoDB database name.');
  }
  return name;
}

function assertMigrationDatabase(uri) {
  const name = databaseNameFromUri(uri);
  if (name.toLowerCase() === PRODUCTION_DATABASE) {
    throw new Error('Migration refused: Production database job_assistant is prohibited.');
  }
  return name;
}

function safeMongoErrorDetails(err, phase) {
  const chain = [];
  const seen = new Set();
  for (let current = err; current && !seen.has(current) && chain.length < 8; current = current.cause) {
    seen.add(current);
    chain.push(current);
  }
  const isDns = chain.some(e => e.syscall === 'querySrv' || e.syscall === 'queryTxt' ||
    /querySrv|queryTxt|ENOTFOUND|ESERVFAIL|EAI_AGAIN/i.test(String(e.message || '')) ||
    ['ENOTFOUND', 'ESERVFAIL', 'EAI_AGAIN', 'ETIMEOUT'].includes(e.code));
  const redact = value => String(value || '').replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, '[redacted-mongodb-uri]');
  const dnsError = isDns ? chain.find(e => e.syscall === 'querySrv' || e.syscall === 'queryTxt') : null;
  return {
    phase: isDns ? 'dns_resolution' : phase,
    errorName: err?.name || 'Error',
    ...(dnsError?.code || err?.code ? { errorCode: dnsError?.code || err.code } : {}),
    error: redact(err?.message),
    ...(dnsError && dnsError !== err ? { dnsError: redact(dnsError.message) } : {}),
    ...(isDns ? { dnsServers: dns.getServers(), hint: 'Check Atlas hostname and DNS access on UDP/TCP port 53. For these standalone tools, optionally set JF144_USE_CLOUDFLARE_DNS=1.' } : {})
  };
}

module.exports = { configureJf144Dns, databaseNameFromUri, assertMigrationDatabase, safeMongoErrorDetails };
