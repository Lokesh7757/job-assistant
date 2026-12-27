const shared = require('../../config/mongo-safety');
const { databaseNameFromUri } = shared;

const TEST_DATABASE = 'jobflow_jf144_test';

function assertIntegrationDatabase(uri) {
  const name = databaseNameFromUri(uri);
  if (name !== TEST_DATABASE) throw new Error(`Integration test refused: database must be ${TEST_DATABASE}.`);
  return name;
}

module.exports = { ...shared, assertIntegrationDatabase };
