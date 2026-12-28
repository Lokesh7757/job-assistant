const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const suites = {
  unit: ['unit/test-matcher.js', 'unit/test-url-normalization.js', 'unit/test-ranking-refresh.js', 'unit/test-job-extraction.js', 'unit/test-custom-ranking.js'],
  integration: ['integration/test-cv-upload.js', 'integration/test-workflow-jf131-133.js'],
  reliability: ['reliability/test-reliability.js', 'reliability/test-crash-and-race-jf135-136.js', 'reliability/test-scheduling-crash-recovery-jf138b.js', 'reliability/test-jf144-jobsendlock-index.js', 'reliability/test-jf144-reliability.js'],
  security: ['security/test-auth-security.js', 'security/test-jf144-mongo-safety.js', 'security/test-mongo-local-config.js', 'security/test-login-db-503-jf141.js'],
  regression: ['regression/test-pipeline.js', 'regression/test-delivery-workflow.js', 'regression/test-pdf-review.js', 'regression/test-pagination.js', 'regression/test-scheduled-dispatch.js', 'regression/test-jf145-send-env.js']
};

const selection = process.argv[2] || 'default';
if (selection !== 'default' && !Object.hasOwn(suites, selection)) throw new Error('Unknown test suite.');
const files = selection === 'default' ? Object.values(suites).flat() : suites[selection];
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/MONGODB|GMAIL|SMTP|TELEGRAM|CRON_SECRET|APP_API_KEY|ADMIN_|SESSION_SECRET|DB_AUTO_MIGRATE/i.test(key)) delete env[key];
}
Object.assign(env, { NODE_ENV: 'test', MONGODB_URI: '', SCHEDULER_ENABLED: 'false', DB_AUTO_MIGRATE: 'false' });

for (const file of files) {
  console.log(`\nRunning ${file}`);
  const result = spawnSync(process.execPath, [path.join(root, 'tests', file)], { cwd: root, env, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    console.error(`Suite stopped at ${file}.`);
    process.exit(result.status || 1);
  }
}
console.log(`\nPassed ${files.length} ${selection} test files.`);
