/**
 * JF-141 — Production Login Database 503 & Initialization Reliability Test Suite
 *
 * Tests all 10 scenarios with mocked Mongoose calls (no real DB, no secrets, no emails):
 *   1. Missing MONGODB_URI in production rejects with MONGODB_URI_REQUIRED (no local JSON fallback)
 *   2. Failed initial connection clears _initPromise and propagates error
 *   3. Connection timeout rejects and clears _initPromise
 *   4. Rejected initialization promise recovery (including synchronous missing-URI rejection!)
 *   5. Subsequent successful initialization recovers cleanly
 *   6. AuthSession DB write failure returns HTTP 500 without setting session cookie
 *   7. Login when DB is available returns 200 + HttpOnly session cookie + csrfToken
 *   8. Login when DB initialization fails returns HTTP 503 {"error":"Database temporarily unavailable."}
 *   9. Concurrent initialization shares one single-flight mongoose.connect() call
 *  10. Warm-instance disconnect (readyState !== 1) triggers clean reconnection attempt
 */
const assert = require('assert');
const mongoose = require('mongoose');
const { hashPassword } = require('../../auth');
const { isolateTestStore } = require('../helpers/testStore');

isolateTestStore();

const ADMIN_USER = 'jf141admin';
const ADMIN_PASS = 'StrongTestPass!141';
const ADMIN_HASH = hashPassword(ADMIN_PASS);

function withMockedEnv(overrides, fn) {
  const saved = {};
  for (const k of Object.keys(overrides)) {
    saved[k] = process.env[k];
    if (overrides[k] === undefined) delete process.env[k];
    else process.env[k] = overrides[k];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of Object.keys(saved)) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    });
}

async function run() {
  const { initDatabase, resetDatabaseStateForTests, db } = require('../../db');
  const origConnect = mongoose.connect.bind(mongoose);
  const origDisconnect = mongoose.disconnect.bind(mongoose);
  const origReadyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

  const restoreMongoose = () => {
    mongoose.connect = origConnect;
    mongoose.disconnect = origDisconnect;
    if (origReadyDesc) {
      Object.defineProperty(mongoose.connection, 'readyState', origReadyDesc);
    }
  };

  let passed = 0;
  const check = async (name, fn) => {
    try {
      await fn();
      passed++;
      console.log(`  PASS: ${name}`);
    } finally {
      restoreMongoose();
    }
  };

  // 1. Missing MONGODB_URI in production rejects with MONGODB_URI_REQUIRED (no local fallback)
  await check('1. Missing MONGODB_URI in production rejects without local JSON fallback', async () => {
    resetDatabaseStateForTests();
    await withMockedEnv({ NODE_ENV: 'production', MONGODB_URI: '' }, async () => {
      await assert.rejects(
        () => initDatabase(),
        err => /MONGODB_URI_REQUIRED/.test(err.message) && err.dbPhase === 'configuration'
      );
      assert.strictEqual(db.isInitialized(), false);
      assert.strictEqual(db.isConnected(), false);
    });
  });

  // 2. Failed initial connection rejects cleanly & redacts any URI in error message
  await check('2. Failed initial connection rejects cleanly and redacts URI credentials', async () => {
    resetDatabaseStateForTests();
    let calls = 0;
    mongoose.connect = async () => {
      calls++;
      const err = new Error('Connection failed for mongodb+srv://user:secret@cluster.test/db');
      err.name = 'MongoServerSelectionError';
      err.code = 'ECONNREFUSED';
      throw err;
    };
    await withMockedEnv({ NODE_ENV: 'production', MONGODB_URI: 'mongodb://invalid.test/jobflow_test' }, async () => {
      await assert.rejects(
        () => initDatabase(),
        err => err.dbPhase === 'connection' && err.code === 'ECONNREFUSED'
      );
      assert.strictEqual(calls, 1);
      assert.strictEqual(db.isInitialized(), false);
      assert.ok(!String(db.getConnectionError()).includes('user:secret'), 'Connection error must redact URI credentials');
      assert.ok(String(db.getConnectionError()).includes('[redacted-mongodb-uri]'));
    });
  });

  // 3. Connection timeout rejects cleanly
  await check('3. Connection timeout rejects cleanly and resets state', async () => {
    resetDatabaseStateForTests();
    mongoose.connect = async () => {
      const err = new Error('Server selection timed out after 15000 ms');
      err.name = 'MongoServerSelectionError';
      err.code = 'ETIMEDOUT';
      throw err;
    };
    await withMockedEnv({ NODE_ENV: 'production', MONGODB_URI: 'mongodb://timeout.test/jobflow_test' }, async () => {
      await assert.rejects(() => initDatabase(), err => /timed out/i.test(err.message));
      assert.strictEqual(db.isInitialized(), false);
    });
  });

  // 4. Rejected initialization promise recovery (both synchronous missing-URI and async connect errors)
  await check('4. Rejected _initPromise clears on both missing-URI and connect failure', async () => {
    resetDatabaseStateForTests();
    await withMockedEnv({ NODE_ENV: 'production', MONGODB_URI: '' }, async () => {
      await assert.rejects(() => initDatabase(), err => /MONGODB_URI_REQUIRED/.test(err.message));
    });
    // Now verify next call is NOT poisoned and actually reaches mongoose.connect
    let attempt = 0;
    mongoose.connect = async () => {
      attempt++;
      throw new Error(`attempt ${attempt} failed`);
    };
    await withMockedEnv({ NODE_ENV: 'production', MONGODB_URI: 'mongodb://retry.test/jobflow_test' }, async () => {
      await assert.rejects(() => initDatabase(), /attempt 1 failed/);
      await assert.rejects(() => initDatabase(), /attempt 2 failed/);
      assert.strictEqual(attempt, 2, 'Failed init must never permanently poison _initPromise');
    });
  });

  // 5. Subsequent successful initialization recovers cleanly
  await check('5. Subsequent successful initDatabase() recovers cleanly after prod failure', async () => {
    resetDatabaseStateForTests();
    await withMockedEnv({ NODE_ENV: 'production', MONGODB_URI: '' }, async () => {
      await assert.rejects(() => initDatabase(), err => /MONGODB_URI_REQUIRED/.test(err.message));
    });
    await withMockedEnv({ NODE_ENV: 'test', MONGODB_URI: '' }, async () => {
      const res = await initDatabase();
      assert.strictEqual(res.initialized, true);
      assert.strictEqual(db.isInitialized(), true);
    });
  });

  // 6. AuthSession DB write failure returns HTTP 500 without setting session cookie
  await check('6. AuthSession write failure during login returns 500 without session cookie', async () => {
    resetDatabaseStateForTests();
    await withMockedEnv({
      NODE_ENV: 'test',
      MONGODB_URI: '',
      ADMIN_USERNAME: ADMIN_USER,
      ADMIN_PASSWORD_HASH: ADMIN_HASH,
      SCHEDULER_ENABLED: 'false'
    }, async () => {
      const app = require('../../server');
      const server = app.listen(0, '127.0.0.1');
      await new Promise(r => server.once('listening', r));
      const port = server.address().port;
      const origCreate = db.createAuthSession.bind(db);
      db.createAuthSession = async () => { throw new Error('Simulated AuthSession write failure'); };
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS })
        });
        assert.strictEqual(res.status, 500);
        assert.strictEqual(res.headers.get('set-cookie'), null, 'Must never set cookie on AuthSession write failure');
        const body = await res.json();
        assert.strictEqual(body.error, 'Authentication failed.');
      } finally {
        db.createAuthSession = origCreate;
        await new Promise(r => server.close(r));
      }
    });
  });

  // 7. Login when DB is available succeeds with HttpOnly cookie and csrfToken
  await check('7. Login succeeds when DB is available (200 + session cookie + csrfToken)', async () => {
    resetDatabaseStateForTests();
    await withMockedEnv({
      NODE_ENV: 'test',
      MONGODB_URI: '',
      ADMIN_USERNAME: ADMIN_USER,
      ADMIN_PASSWORD_HASH: ADMIN_HASH,
      SCHEDULER_ENABLED: 'false'
    }, async () => {
      const app = require('../../server');
      const server = app.listen(0, '127.0.0.1');
      await new Promise(r => server.once('listening', r));
      const port = server.address().port;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS })
        });
        assert.strictEqual(res.status, 200);
        const cookie = res.headers.get('set-cookie') || '';
        assert.ok(cookie.includes('jf_session=') && cookie.includes('HttpOnly'), 'Expected HttpOnly jf_session cookie');
        const body = await res.json();
        assert.strictEqual(body.ok, true);
        assert.strictEqual(body.username, ADMIN_USER);
        assert.ok(body.csrfToken);
      } finally {
        await new Promise(r => server.close(r));
      }
    });
  });

  // 8. Login when DB initialization fails returns HTTP 503 {"error":"Database temporarily unavailable."}
  await check('8. Login when DB init fails returns HTTP 503 Database temporarily unavailable', async () => {
    delete require.cache[require.resolve('../../server')];
    resetDatabaseStateForTests();
    mongoose.connect = async () => {
      const err = new Error('MongoServerSelectionError: Atlas unreachable');
      err.name = 'MongoServerSelectionError';
      err.code = 'ENOTFOUND';
      throw err;
    };
    await withMockedEnv({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb://atlas-unreachable.test/jobflow',
      ADMIN_USERNAME: ADMIN_USER,
      ADMIN_PASSWORD_HASH: ADMIN_HASH,
      SCHEDULER_ENABLED: 'false'
    }, async () => {
      const app = require('../../server');
      const server = app.listen(0, '127.0.0.1');
      await new Promise(r => server.once('listening', r));
      const port = server.address().port;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS })
        });
        assert.strictEqual(res.status, 503);
        const body = await res.json();
        assert.deepStrictEqual(body, { error: 'Database temporarily unavailable.' });
      } finally {
        await new Promise(r => server.close(r));
        delete require.cache[require.resolve('../../server')];
      }
    });
  });

  // 9. Concurrent initialization shares one single-flight mongoose.connect() call
  await check('9. Concurrent initDatabase() calls share one single-flight connect attempt', async () => {
    resetDatabaseStateForTests();
    let connectCalls = 0;
    mongoose.connect = async () => {
      connectCalls++;
      await new Promise(r => setTimeout(r, 60));
      throw new Error('simulated concurrent failure');
    };
    await withMockedEnv({ NODE_ENV: 'production', MONGODB_URI: 'mongodb://singleflight.test/jobflow_test' }, async () => {
      const results = await Promise.allSettled([
        initDatabase(),
        initDatabase(),
        initDatabase(),
        initDatabase(),
        initDatabase()
      ]);
      assert.strictEqual(connectCalls, 1, '5 concurrent initDatabase calls must share 1 connect attempt');
      assert.strictEqual(results.filter(r => r.status === 'rejected').length, 5);
    });
  });

  // 10. Warm-instance disconnect triggers reconnect on next initDatabase() call
  await check('10. Warm-instance disconnect (readyState !== 1) triggers reconnect', async () => {
    resetDatabaseStateForTests();
    let connectCalls = 0;
    let fakeReadyState = 0;
    Object.defineProperty(mongoose.connection, 'readyState', {
      configurable: true,
      get: () => fakeReadyState
    });
    mongoose.connect = async () => {
      connectCalls++;
      fakeReadyState = 0;
      const err = new Error('reconnect attempted');
      throw err;
    };
    mongoose.disconnect = async () => { fakeReadyState = 0; };

    await withMockedEnv({ NODE_ENV: 'production', MONGODB_URI: 'mongodb://warm.test/jobflow_test' }, async () => {
      // First attempt fails -> reconnect counter = 1
      await assert.rejects(() => initDatabase(), /reconnect attempted/);
      assert.strictEqual(connectCalls, 1);
      // Second attempt runs fresh (not poisoned) -> reconnect counter = 2
      await assert.rejects(() => initDatabase(), /reconnect attempted/);
      assert.strictEqual(connectCalls, 2);
    });
  });

  console.log(`\nJF-141 Login DB 503 Investigation tests: ${passed}/10 PASSED`);
}

run().catch(err => {
  console.error('JF-141 TEST FAILED:', err);
  process.exit(1);
});
