const fs = require('fs');
const os = require('os');
const path = require('path');

function isolateTestStore() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jobflow-test-'));
  process.env.NODE_ENV = 'test';
  process.env.JOBFLOW_TEST_DATA_FILE = path.join(directory, 'data.json');
  const resumes = path.join(directory, 'resumes');
  fs.mkdirSync(resumes);
  for (const profile of require('./matchingEngine').PROFILES) {
    fs.writeFileSync(path.join(resumes, profile.resumeFile), '%PDF-1.4\n% Synthetic test fixture\n');
  }
  process.env.JOBFLOW_TEST_RESUMES_DIR = resumes;
  process.on('exit', () => fs.rmSync(directory, { recursive: true, force: true }));
}

module.exports = { isolateTestStore };
