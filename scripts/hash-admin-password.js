'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { hashPassword } = require('../auth');

const ENV_PATH = path.resolve(__dirname, '..', '.env');

function promptHidden(question) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('Interactive terminal required for hidden password input.'));
      return;
    }

    process.stdout.write(question);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    let value = '';

    const onData = chunk => {
      const str = chunk.toString('utf8');
      for (const ch of str) {
        if (ch === '\n' || ch === '\r' || ch === '\u0004') {
          cleanup();
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          process.stdout.write('\n');
          reject(new Error('Aborted.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };

    const cleanup = () => {
      stdin.removeListener('data', onData);
      if (typeof stdin.setRawMode === 'function') stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };

    stdin.resume();
    if (typeof stdin.setRawMode === 'function') stdin.setRawMode(true);
    stdin.on('data', onData);
  });
}

function upsertEnvVar(content, key, value) {
  const line = `${key}=${value}`;
  const regex = new RegExp(`^${key}=.*$`, 'm');
  if (regex.test(content)) {
    return content.replace(regex, line);
  }
  const suffix = content.endsWith('\n') || content.length === 0 ? '' : '\n';
  return `${content}${suffix}${line}\n`;
}

async function main() {
  const writeEnv = process.argv.includes('--write-env');
  const rotateSessionSecret = process.argv.includes('--rotate-session-secret');

  if (!writeEnv && !rotateSessionSecret) {
    console.log('Usage:');
    console.log('  node scripts/hash-admin-password.js --write-env');
    console.log('  node scripts/hash-admin-password.js --write-env --rotate-session-secret');
    process.exitCode = 1;
    return;
  }

  let newHash = null;
  if (writeEnv) {
    const password = await promptHidden('Enter new admin password (input hidden, min 8 chars): ');
    const confirm = await promptHidden('Confirm new admin password (input hidden): ');
    if (password !== confirm) {
      throw new Error('Passwords do not match. No files were modified.');
    }
    newHash = hashPassword(password);
  }

  let envContent = '';
  if (fs.existsSync(ENV_PATH)) {
    envContent = fs.readFileSync(ENV_PATH, 'utf8');
  }

  const updatedKeys = [];
  if (newHash) {
    envContent = upsertEnvVar(envContent, 'ADMIN_PASSWORD_HASH', newHash);
    updatedKeys.push('ADMIN_PASSWORD_HASH');
  }

  if (rotateSessionSecret) {
    const sessionSecret = crypto.randomBytes(48).toString('base64url');
    envContent = upsertEnvVar(envContent, 'SESSION_SECRET', sessionSecret);
    updatedKeys.push('SESSION_SECRET');
  }

  fs.writeFileSync(ENV_PATH, envContent, { encoding: 'utf8', mode: 0o600 });
  console.log(`Updated ${updatedKeys.join(', ')} in .env without printing secret values.`);
  console.log('Restart your local server for the changes to take effect.');
}

main().catch(err => {
  console.error('Error:', err.message);
  process.exitCode = 1;
});
