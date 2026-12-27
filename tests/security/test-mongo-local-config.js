const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { validateMongoUri } = require('../../config/mongo-config');

test('rejects example URI and incomplete credentials without exposing them', () => {
  for (const uri of ['mongodb+srv://<user>:<password>@cluster0.mongodb.net/db', 'mongodb+srv://user:secret@cluster0.mongodb.net/db', 'invalid']) {
    assert.throws(() => validateMongoUri(uri), err => err.message.includes('MONGODB_URI_INVALID') && !err.message.includes('secret'));
  }
  assert.doesNotThrow(() => validateMongoUri('mongodb://127.0.0.1:27017/jobflow_jf144_test'));
});

function checkDatabaseMode(nodeEnv, uri, assertions) {
  const script = `
    const assert = require('node:assert/strict');
    const mongoose = require('mongoose');
    mongoose.connect = () => { throw new Error('Unexpected connection attempt'); };
    const { initDatabase, db } = require(process.cwd() + '/db');
    (async () => { ${assertions} })().catch(err => { console.error(err.message); process.exitCode = 1; });
  `;
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: require('node:path').resolve(__dirname, '../..'), encoding: 'utf8',
    env: { ...process.env, NODE_ENV: nodeEnv, MONGODB_URI: uri, DB_AUTO_MIGRATE: 'false' }
  });
  assert.equal(result.status, 0, result.stderr);
}

test('development without MongoDB uses local JSON', () => {
  checkDatabaseMode('development', '', "assert.equal((await initDatabase()).mode, 'local'); assert.equal(db.getStorageMode(), 'local');");
});

test('production without MongoDB fails closed', () => {
  checkDatabaseMode('production', '', "await assert.rejects(initDatabase(), /MONGODB_URI_REQUIRED/); assert.notEqual(db.getStorageMode(), 'local');");
});

test('example URI fails before connecting', () => {
  checkDatabaseMode('development', 'mongodb+srv://user:secret@cluster0.mongodb.net/db', "await assert.rejects(initDatabase(), /MONGODB_URI_INVALID/);");
});
