const test = require('node:test');
const assert = require('node:assert/strict');
const {
  configureJf144Dns, assertMigrationDatabase, assertIntegrationDatabase, safeMongoErrorDetails
} = require('./jf144-mongo-safety');

test('migration refuses Production, encoded names, missing names and overrides', () => {
  for (const uri of [
    'mongodb+srv://user:pass@cluster/job_assistant',
    'mongodb://localhost/JOB_ASSISTANT',
    'mongodb://localhost/job%5Fassistant',
    'mongodb://localhost',
    'mongodb://localhost/safe?dbName=job_assistant'
  ]) assert.throws(() => assertMigrationDatabase(uri));
  assert.equal(assertMigrationDatabase('mongodb://localhost:27017/jobflow_jf144_test'), 'jobflow_jf144_test');
});

test('integration test permits only the exact isolated database', () => {
  assert.equal(assertIntegrationDatabase('mongodb://localhost:27017/jobflow_jf144_test?authSource=admin'), 'jobflow_jf144_test');
  for (const uri of [
    'mongodb://localhost/job_assistant', 'mongodb://localhost/other_test',
    'mongodb://localhost/JOBFLOW_JF144_TEST', 'mongodb://localhost',
    'mongodb://localhost/jobflow_jf144_test?DBNAME=job_assistant'
  ]) assert.throws(() => assertIntegrationDatabase(uri));
});

test('Cloudflare DNS is opt-in and uses the supplied resolver', () => {
  const calls = [];
  const resolver = { setServers: servers => calls.push(servers) };
  assert.equal(configureJf144Dns({}, resolver), false);
  assert.equal(calls.length, 0);
  assert.equal(configureJf144Dns({ JF144_USE_CLOUDFLARE_DNS: '1' }, resolver), true);
  assert.deepEqual(calls, [['1.1.1.1', '1.0.0.1']]);
});

test('DNS refusal is classified through a cause and URI credentials are redacted', () => {
  const cause = Object.assign(new Error('querySrv ECONNREFUSED _mongodb._tcp.example'), { syscall: 'querySrv', code: 'ECONNREFUSED' });
  const err = new Error('Cannot connect to mongodb+srv://user:secret@cluster/db', { cause });
  const details = safeMongoErrorDetails(err, 'migration');
  assert.equal(details.phase, 'dns_resolution');
  assert.equal(details.errorCode, 'ECONNREFUSED');
  assert.ok(details.dnsServers.length);
  assert.doesNotMatch(JSON.stringify(details), /secret|user:pass/);
  assert.equal(safeMongoErrorDetails(new Error('authentication failed'), 'migration').phase, 'migration');
});
