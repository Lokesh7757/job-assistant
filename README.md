# Personal Job Application Assistant (Hardened Edition)

A personal dashboard for collecting developer job postings from Telegram, ranking suitable CVs, preparing personalized job application emails, and dispatching them via Gmail with attachments.

## Key Features & Hardening
- **Multi-CV Matching**: Scores jobs across four developer profiles (React, Node.js, Angular, Full Stack) and selects the best-matching resume PDF.
- **Robust Field Extraction**: Parses job title, company, location, experience, salary, skills, and HR contact emails with emoji and formatting resilience.
- **Security Hardened**:
  - **Path Traversal Protection**: Enforces strict directory containment on CV attachments.
  - **Anti-Spam Rate Limiting**: Restricts email dispatch frequency (max 10 emails / 15 minutes) to protect your Gmail account against abuse or Google lockouts.
  - **CSRF & Origin Verification**: Rejects cross-site request forgery attacks on state-mutating actions.
  - **HTTP Security Headers**: Enforces strict CSP, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and Referrer policies.
  - **Unauthenticated Dashboard API**: The dashboard API has no app-level authentication. Deploy only behind trusted access controls; scheduled dispatch remains protected by `CRON_SECRET`.
  - **Thread-Safe Atomic Storage**: Prevents file corruption and race conditions during simultaneous Telegram polling and user actions.

---

## Requirements
- Node.js 20+
- Gmail account with 2-Step Verification and a private Google App Password
- Optional: Telegram bot token with channel access for automated ingestion

---

## Setup & Running Locally (Windows PowerShell)

1. Open PowerShell in this folder:
   ```powershell
   npm install
   Copy-Item .env.example .env
   ```

2. Open `.env` and fill in your details:
   ```dotenv
   GMAIL_USER=your_email@gmail.com
   GMAIL_APP_PASSWORD=your_google_app_password
   USER_FULL_NAME=Your Full Name
   PORT=3000
   ```

3. Start the application:
   ```powershell
   npm start
   ```

4. Open your browser:
   ```
   http://localhost:3000
   ```

---

## Gmail App Password Instructions
1. Enable **2-Step Verification** on your Google Account.
2. Visit https://myaccount.google.com/apppasswords and generate an App Password for **Mail**.
3. Copy the 16-character password into `GMAIL_APP_PASSWORD` in your `.env` file.
4. **Security Notice**: Never commit `.env` or share your app password. It is only read locally by the server.

---

## Telegram Channel Ingestion (Optional)
1. Message `@BotFather` on Telegram to create a bot and copy its token.
2. Add your bot as an admin to your target Telegram channel (`@merntech` or your own channel) with permission to read channel posts.
3. Put the token in `TELEGRAM_BOT_TOKEN` in `.env`.
4. Run `npm start`. Jobs posted to the channel will be parsed automatically.

---

## File Structure
- [server.js](file:///e:/job-assistant-mvp/job-assistant-mvp/server.js) — Security middleware, API routing, atomic storage, regex parser, email dispatcher, Telegram long polling
- [public/](file:///e:/job-assistant-mvp/job-assistant-mvp/public/) — Hardened dashboard UI ([index.html](file:///e:/job-assistant-mvp/job-assistant-mvp/public/index.html), [app.js](file:///e:/job-assistant-mvp/job-assistant-mvp/public/app.js), [styles.css](file:///e:/job-assistant-mvp/job-assistant-mvp/public/styles.css))
- [resumes/](file:///e:/job-assistant-mvp/job-assistant-mvp/resumes/) — Resume PDF directory
- [data.json](file:///e:/job-assistant-mvp/job-assistant-mvp/data.json) — Atomic local data store
- [.env.example](file:///e:/job-assistant-mvp/job-assistant-mvp/.env.example) — Safe configuration template
"# job-assistant" 
