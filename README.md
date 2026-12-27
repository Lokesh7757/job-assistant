# JobFlow

JobFlow collects job postings, ranks CV profiles, prepares application drafts, tracks applications, and supports email dispatch and scheduled follow-ups.

## Technology

Node.js, Express, Mongoose and MongoDB, a browser dashboard using plain JavaScript and CSS, Nodemailer, and Playwright for browser checks. Development can use the existing atomic JSON store.

## Project layout

```text
server.js                 Express application and local entry point
db.js                     Storage models, initialization and workflows
*.js                      Shared application modules
public/                   Dashboard HTML, JavaScript and CSS
resumes/                  CV PDFs
tests/
  unit/                   Matching, extraction, ranking and URL tests
  integration/            Local workflow and opt-in MongoDB tests
  reliability/            Crash recovery, locking and JF-144 tests
  security/               Authentication and configuration safeguards
  regression/             Pipeline, delivery, UI and other regression tests
  helpers/                Isolated stores and test runners
migrations/               Standalone database migrations
scripts/                  Operator diagnostics and password utility
docs/                     Workflow guide
package.json              Commands and dependencies
vercel.json               Vercel cron configuration
```

The server and shared modules remain at the root to preserve existing module paths, data paths and deployment entry points.

## Local setup without .env

Install a Node.js version supported by `package.json` and run these commands from the repository root.

```powershell
npm.cmd ci
$env:NODE_ENV = "development"
$env:MONGODB_URI = ""
npm.cmd start
```

Open http://localhost:3000. With no MongoDB URI, development uses the local `data.json` file. This file is ignored by Git. Production refuses to use JSON storage.

Browser login requires `ADMIN_USERNAME` and `ADMIN_PASSWORD_HASH` supplied securely to the server environment. API access requires a session or `APP_API_KEY`. Email and Telegram features require their respective credentials. Do not use example values as credentials.

## MongoDB and environments

Supply a complete `MONGODB_URI` through the environment when MongoDB is needed. Obtain it from the authorized configuration for that environment. Never commit it or copy credentials into source code. The application does not load `.env.example` automatically.

Local JSON contains local records only. Settings on another device are not transferred by Git. Vercel Production uses its own environment variables and database. Local startup does not access that data unless a MongoDB URI is explicitly configured.

## Commands

| Command | Purpose |
| --- | --- |
| `npm start` | Start the server |
| `npm run dev` | Start with Node watch mode |
| `npm test` | Run all local automated suites |
| `npm run test:unit` | Matching and extraction tests |
| `npm run test:integration` | Local workflow and CV tests |
| `npm run test:reliability` | Recovery and locking tests |
| `npm run test:security` | Authentication and configuration tests |
| `npm run test:regression` | Pipeline, delivery and scheduling regressions |
| `npm run test:ui` | Optional Playwright browser checks |

On Windows use `npm.cmd` in PowerShell if script execution is restricted. Individual files can be run with `node tests/<category>/<file>.js`. The local suite removes inherited database and messaging credentials and disables the scheduler. Browser checks require a Playwright Chromium installation.

## Live database tests

Live tests are excluded from `npm test`. They require `JOBFLOW_ALLOW_MONGO_TESTS=1` and a securely supplied `JOBFLOW_MONGODB_TEST_URI` targeting a dedicated disposable database. These tests can create indexes, change records and, in the integration suite, clear migration records. Never point them at Production or a shared database.

| Command | Required database |
| --- | --- |
| `npm run test:mongo` | `jobflow_integration_test` |
| `npm run test:jf140` | `jobflow_jf140_test` |
| `npm run test:jf144:mongo` | `jobflow_jf144_test` |

`npm run test-email` is a manual SMTP credential verification and requires `ALLOW_GMAIL_VERIFY=1`. It does not send a message and is excluded from local suites.

## Migrations

Review the target database, backup and migration code before any authorized execution. Standalone index scripts support a read-only preflight using `--dry-run` and a securely configured connection. For example, the JobSendLock script is `node migrations/add-jobsendlock-index.js --dry-run`. It refuses the `job_assistant` database. The concurrency index script is `node migrations/add-concurrency-indexes.js --dry-run`. Both commands connect to the configured database.

The application only runs its automatic migration path when explicitly enabled. Keep `DB_AUTO_MIGRATE` disabled unless an approved rollout requires it.

## Production and scheduler safety

Vercel uses the root Express entry point and `vercel.json`. Configure `NODE_ENV=production`, `MONGODB_URI`, `CRON_SECRET`, `APP_API_KEY`, `ADMIN_USERNAME` and `ADMIN_PASSWORD_HASH` securely in the deployment environment. Configure email or Telegram credentials only when those integrations are intended. Use a strong unique admin password hash and restrict access to deployment secrets.

Scheduled dispatch is opt-in through `SCHEDULER_ENABLED=true`. `JOBFLOW_DISABLE_SCHEDULER=true` overrides it. The configured Vercel cron endpoint requires a valid bearer `CRON_SECRET`. Keep scheduling disabled during testing and review pending events before enabling dispatch.

See [the workflow guide](docs/JOBFLOW_WORKFLOW_GUIDE.md) for application usage and release checks.
