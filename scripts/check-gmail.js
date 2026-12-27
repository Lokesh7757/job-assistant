require('dotenv').config();
const nodemailer = require('nodemailer');

if (process.env.ALLOW_GMAIL_VERIFY !== '1') {
  console.error('Gmail SMTP verification is disabled. Set ALLOW_GMAIL_VERIFY=1 for this manual diagnostic.');
  process.exit(1);
}

const user = (process.env.GMAIL_USER || '').trim();
const rawPass = (process.env.GMAIL_APP_PASSWORD || '').trim();
const pass = rawPass.replace(/\s/g, '');

console.log('--------------------------------------------------');
console.log('Testing Gmail SMTP Connection');
console.log('--------------------------------------------------');
console.log(`Credentials configured: ${Boolean(user && pass)}`);
console.log('Connecting to smtp.gmail.com:465 ...\n');

if (!user || !pass) {
  console.error('ERROR: GMAIL_USER or GMAIL_APP_PASSWORD is missing in .env file.');
  process.exit(1);
}

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: { user, pass }
});

transporter.verify((err) => {
  if (err) {
    console.error('❌ Google rejected the login credentials:');
    console.error('SMTP verification failed. Check the configured credentials and network access.');
    console.log('Why did Google reject this?');
    console.log('1. The App Password in .env has expired, was revoked, or had a typo.');
    console.log('2. Make sure 2-Step Verification is turned ON for this Google account:');
    console.log('   https://myaccount.google.com/security');
    console.log('3. Generate a brand new 16-character App Password here:');
    console.log('   https://myaccount.google.com/apppasswords');
    console.log('4. Replace GMAIL_APP_PASSWORD in .env with the new 16-character password.\n');
    process.exit(1);
  } else {
    console.log('✅ SUCCESS: Gmail credentials verified successfully!');
    console.log('Your application can now send emails through Gmail without issues.');
    process.exit(0);
  }
});
