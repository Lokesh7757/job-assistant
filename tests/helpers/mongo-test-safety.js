const { databaseNameFromUri } = require('../../config/mongo-safety');

function requireIsolatedMongoTest(uri, expectedName) {
  if (process.env.JOBFLOW_ALLOW_MONGO_TESTS !== '1') {
    throw new Error('Live MongoDB tests require JOBFLOW_ALLOW_MONGO_TESTS=1 and a dedicated disposable database.');
  }
  if (databaseNameFromUri(uri) !== expectedName) {
    throw new Error(`Live MongoDB test requires database ${expectedName}.`);
  }
}

module.exports = { requireIsolatedMongoTest };
